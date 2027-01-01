import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHostHistory, type MemoryHostHistory } from "../src/browser/host-history.js";
import { ModulesPage } from "../src/browser/ModulesPages.js";
import { SHELL_STYLESHEET } from "../src/browser/shell-styles.js";
import type { DiscoverView } from "../src/dashboard-routes.js";
import { type DashboardSettings, NO_SETTINGS_ACCESS } from "../src/host-protocol.js";
import type { InstalledModule, ModuleBack } from "../src/module-installer-protocol.js";
import {
  createModuleServer,
  INSTALLED,
  LAST_VERSION,
  type ModuleServer,
  OFFER,
  REQUEST,
  SERVICE,
  UPDATE,
} from "./support/module-installer.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Discover and Installed (ADR 0143): what each shows, what is asked before a change, how the change is
 * followed while the server is away, and what is said when it is done or didn't work.
 */

const NOW = new Date("2026-12-31T12:00:00Z");
/** On a clock that only the tests move (`until`), so nothing here depends on how fast this computer is. */
const TIMING = { busyAfterMs: 60_000, longAfterMs: 60_000, pollMs: 2, rereadMs: [10] };
/** Everything is soon slow. */
const IMPATIENT = { ...TIMING, busyAfterMs: 20, longAfterMs: 20 };
const BACK = { href: "/settings", label: "Back to Settings", onBack: () => undefined };
const SETTINGS: DashboardSettings = {
  access: { ...NO_SETTINGS_ACCESS, review: true },
  modules: [{ available: true, id: "signage", name: "Signage" }],
  sections: ["access", "discover"],
  systemUpdate: false,
  updates: 0,
};

let container: HTMLDivElement;
let root: Root;
let history: MemoryHostHistory;
const onModulesChanged = vi.fn(async () => undefined);

beforeEach(() => {
  beginSteps();
  // With a real clock, a page that asks again sooner than it is drawn would never let `act` end.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  history = createMemoryHostHistory("/settings/discover");
  onModulesChanged.mockClear();
});
afterEach(async () => {
  await endSteps(() => root.unmount());
  vi.useRealTimers();
  container.remove();
});

const query = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
function required(testId: string): HTMLElement {
  const element = query(testId);
  if (element === null) throw new Error(`Missing ${testId}`);
  return element;
}
const said = (testId: string) => required(testId).textContent ?? "";

/** Lets requests and waits pass, one look at the server at a time, until something is so. */
async function until(check: () => void): Promise<void> {
  for (let looks = 1; ; looks++) {
    await act(() => vi.advanceTimersByTimeAsync(TIMING.pollMs));
    try {
      check();
      return;
    } catch (error) {
      if (looks === 500) throw error;
    }
  }
}
const shows = (testId: string) => until(() => void required(testId));
const gone = (testId: string) => until(() => expect(query(testId)).toBeNull());

async function click(testId: string): Promise<void> {
  const element = required(testId);
  await act(async () => {
    element.focus();
    element.click();
  });
}

async function render(
  server: ModuleServer,
  options: {
    readonly view?: DiscoverView;
    readonly pages?: readonly string[];
    readonly settings?: DashboardSettings;
    readonly revision?: number;
    readonly timing?: typeof TIMING;
  } = {},
): Promise<void> {
  const config = configs.get(server) ?? {
    apiBaseUrl: "https://dashboard.example.test",
    fetch: server.fetch,
  };
  configs.set(server, config);
  await act(async () => {
    root.render(
      <ModulesPage
        back={BACK}
        config={config}
        hasPage={(id) => (options.pages ?? []).includes(id)}
        history={history}
        now={() => NOW}
        onModulesChanged={onModulesChanged}
        revision={options.revision ?? 0}
        settings={options.settings ?? SETTINGS}
        timing={options.timing ?? TIMING}
        view={options.view ?? "browse"}
      />,
    );
  });
  await until(() => expect(container.querySelector(".ek-message--loading")).toBeNull());
}
/** One stable config for each server, as the Dashboard has. */
const configs = new WeakMap<ModuleServer, { apiBaseUrl: string; fetch: typeof fetch }>();

/** The server did what was asked: Announcements is there, and there is nothing open. */
function installed(server: ModuleServer, more: Partial<InstalledModule> = {}): void {
  server.view = {
    ...server.view,
    found: server.view.found.filter((module) => !("digest" in module)),
    installed: [
      ...server.view.installed,
      { ...INSTALLED.countdown, id: "announcements", name: "Announcements", ...more },
    ],
  };
  server.request = { ...REQUEST, state: "done", step: null };
}

async function chooseFrom(moduleId: string, item: string): Promise<void> {
  await click(`installed-actions-${moduleId}`);
  await click(item);
}

/** Opens the page, asks for Announcements, looks at the question, and confirms it. */
async function install(server: ModuleServer, asked: () => void = () => undefined): Promise<void> {
  await render(server);
  await click("install-announcements");
  asked();
  await click("module-change-confirm");
  await until(() => expect(server.asked).toHaveLength(1));
}

const INSTALL_CALL = `POST /api/v1/module-installer/modules/announcements/install ${JSON.stringify({ digest: OFFER.digest })}`;

describe("Discover", () => {
  it("shows every module there is, and what can be done with each", async () => {
    await render(createModuleServer());

    expect(required("settings-discover-browse").querySelector("h1")?.textContent).toBe("Discover");
    const cards = [...required("discover-modules").children].map((card) => [
      card.querySelector("h2")?.textContent,
      card.querySelector(".ek-shell-module-card__end")?.textContent,
    ]);
    expect(cards).toEqual([
      ["Announcements", "Install"],
      ["Countdown", "Installed"],
      ["Kiosk", "Needs People first"],
      ["People", "Needs a system update"],
      ["Rota", "No version for this system yet"],
      ["Signage", "Installed"],
    ]);
    expect(said("discover-module-announcements")).toContain(OFFER.description);
    // The last look went well, so nothing is said about it.
    expect(query("discover-look-line")).toBeNull();
    expect(query("discover-unavailable")).toBeNull();
  });

  it("keeps the cards inside a phone's screen", () => {
    const rule = /\.ek-shell-modules \{([^}]*)\}/u.exec(SHELL_STYLESHEET)?.[1];
    expect(rule).toContain("grid-template-columns: minmax(0, 1fr)");
  });

  it("offers Install only to an owner", async () => {
    await render(createModuleServer({ owner: false }));
    expect(query("install-announcements")).toBeNull();
    expect(said("discover-module-announcements")).toContain("An owner can install it");
  });

  it("says when modules can't be added on this server", async () => {
    await render(createModuleServer({ available: false, found: [] }));
    expect(said("discover-unavailable")).toBe("Modules can’t be added on this server.");
    expect(required("discover-modules").children).toHaveLength(2);
    expect(query("discover-look")).toBeNull();
  });

  it("says since when it couldn't look for modules, and looks again when asked", async () => {
    const server = createModuleServer({
      completeAt: "2026-12-29T12:00:00Z",
      lookedAt: "2026-12-31T03:10:00Z",
    });
    await render(server);
    expect(said("discover-look-line")).toContain("Couldn’t check for new modules since Tuesday");

    await click("discover-look");
    await until(() => expect(said("discover-look")).toBe("Checking…"));
    expect(server.asked).toEqual(["POST /api/v1/module-installer/look {}"]);
    server.view = { ...server.view, completeAt: server.view.lookedAt };
    server.request = { ...REQUEST, module: null, state: "done", step: null, verb: "look" };
    await gone("discover-look-line");

    // A look that fails says so, whatever the last findings say.
    server.view = { ...server.view, completeAt: null };
    await render(server, { revision: 1 });
    await until(() => expect(said("discover-look-line")).toContain("Couldn’t check"));
    server.refuse = { code: "MODULE_CHANGE_OPEN", status: 409 };
    await click("discover-look");
    await until(() => expect(said("discover-look")).toBe("Check again"));
    expect(said("discover-look-line")).toContain("Couldn’t check for new modules");
  });

  it("asks to look when there is nothing at all yet", async () => {
    await render(
      createModuleServer({ completeAt: null, found: [], installed: [], lookedAt: null }),
    );
    expect(required("settings-discover-browse").textContent).toContain("No modules to add yet");
    expect(said("discover-look")).toBe("Check again");
  });

  it("shows a module that was just removed as soon as it can be added again", async () => {
    const server = createModuleServer({ installed: [] });
    const { found } = server.view;
    // The page opens in the seconds the server takes to look at what there is without it.
    server.view = { ...server.view, found: [] };
    await render(server);
    expect(required("settings-discover-browse").textContent).toContain("No modules to add yet");
    server.view = { ...server.view, found };
    await until(() => expect(required("install-announcements")).toBeTruthy());
  });
});

describe("installing", () => {
  it("says what the module can do, then follows the change until it is there", async () => {
    const server = createModuleServer();
    await render(server, { pages: ["announcements"] });
    await click("install-announcements");

    const window = required("module-change-install");
    expect(window.getAttribute("aria-modal")).toBe("true");
    expect(window.querySelector("h2")?.textContent).toBe("Install Announcements?");
    expect([...required("module-change-access").children].map((line) => line.textContent)).toEqual([
      "Store files",
      "Work with Signage",
    ]);
    // Signage's own icon, since it is here.
    expect(
      required("module-change-access").querySelector('[data-icon="module:monitor-play"]'),
    ).not.toBeNull();
    expect(said("module-change-away")).toBe(
      "The Dashboard will be away for a moment. Screens keep playing.",
    );
    for (const fact of [OFFER.version, OFFER.repository, OFFER.sha256]) {
      expect(said("module-change-details")).toContain(fact);
    }
    // It talks to no service outside, and nothing is said of any.
    expect(query("module-change-services")).toBeNull();
    expect(server.asked).toEqual([]);

    await click("module-change-confirm");
    await until(() => expect(server.asked).toEqual([INSTALL_CALL]));
    expect(required("module-changing").querySelector("h2")?.textContent).toBe(
      "Installing Announcements",
    );
    expect(said("module-changing-step")).toBe("Getting ready");
    expect(required("module-changing").contains(document.activeElement)).toBe(true);
    // It can't be put away while it is being done.
    expect(required("module-changing").querySelector("button")).toBeNull();
    expect(said("discover-module-announcements")).toContain("Installing");

    for (const [step, words] of [
      ["checking", "Checking it"],
      ["stopping", "Adding it"],
      ["starting", "Starting it"],
    ] as const) {
      server.request = { ...REQUEST, step };
      await until(() => expect(said("module-changing-step")).toBe(words));
    }
    // The server is away while it starts again, which is no failure.
    server.request = "away";
    await until(() => expect(said("module-changing-step")).toBe("Starting it"));
    expect(required("module-changing-bar").getAttribute("aria-valuenow")).toBe("70");

    installed(server);
    await shows("module-ready");
    expect(onModulesChanged).toHaveBeenCalledOnce();
    expect(required("module-ready").querySelector("h2")?.textContent).toBe(
      "Announcements is ready",
    );
    expect(said("module-ready")).toContain("Only owners can use it so far.");
    expect(said("discover-module-announcements")).toContain("Installed");

    // Findings follow a change a little later.
    const reads = server.reads();
    await until(() => expect(server.reads()).toBeGreaterThan(reads));

    await click("module-ready-open");
    expect(history.pathname()).toBe("/announcements");
  });

  it("leads to who can use it", async () => {
    const server = createModuleServer();
    await install(server);
    installed(server);
    await shows("module-ready");
    // There is no page to open yet.
    expect(query("module-ready-open")).toBeNull();
    expect(said("module-ready-who")).toBe("Choose who can use it");
    await click("module-ready-who");
    expect(history.pathname()).toBe("/settings/access");
  });

  it("says before installing a module again that whoever could use it can, and is done once they can", async () => {
    const server = createModuleServer({ found: [{ ...OFFER, accessReturns: "all" }] });
    await install(server, () => {
      expect(said("module-change-returns")).toBe(
        "Everyone who could use it before can use it again.",
      );
      expect(query("module-change-waits")).toBeNull();
    });
    installed(server, { accessGiven: true });
    await shows("module-ready");
    expect(said("module-ready")).not.toContain("Only owners");
    expect(query("module-ready-who")).toBeNull();
    await click("module-ready-done");
    await gone("module-ready");
    // Install is no longer there to go back to, so focus goes on from the page.
    expect(document.activeElement).toBe(required("settings-discover-browse"));
  });

  it("says when its new version gives people less than they had, and when some of it waits", async () => {
    await render(
      createModuleServer({ found: [{ ...OFFER, accessReturns: "part", accessWaits: true }] }),
    );
    await click("install-announcements");
    expect(said("module-change-returns")).toBe(
      "Some people can’t do everything they could before.",
    );
    expect(said("module-change-waits")).toBe("Some access waits for review.");
  });

  it("says who can use it as the server has it afterwards, whatever was expected before", async () => {
    // Everyone was to have their access again, and the server couldn't give it back.
    const server = createModuleServer({ found: [{ ...OFFER, accessReturns: "all" }] });
    await install(server);
    installed(server, { accessGiven: false, accessWaits: true });
    await shows("module-ready");
    expect(said("module-ready")).toContain(
      "Only owners can use it so far. Some access waits for review.",
    );
    expect(said("module-ready-who")).toBe("Review access");
    await click("module-ready-who");
    expect(history.pathname()).toBe("/settings/access/review");
  });

  it("claims nothing about who can use it when that couldn't be read, and still leads there", async () => {
    const server = createModuleServer({ found: [{ ...OFFER, accessReturns: "all" }] });
    await install(server);
    installed(server, { accessWaits: true });
    server.viewUnread = true;
    await shows("module-ready");
    expect(required("module-ready").textContent).toBe(
      "Announcements is readyChoose who can use it",
    );
    await click("module-ready-who");
    expect(history.pathname()).toBe("/settings/access");
  });

  it("shows the offer again when it isn't the one that was approved", async () => {
    const server = createModuleServer();
    await render(server);
    await click("install-announcements");
    const newer = { ...OFFER, digest: "e".repeat(64), version: "0.2.0" };
    server.refuse = { code: "OFFER_CHANGED", status: 409 };
    server.view = { ...server.view, found: [newer] };
    await click("module-change-confirm");
    await shows("module-change-changed");
    expect(said("module-change-details")).toContain("0.2.0");

    await click("module-change-confirm");
    await until(() =>
      expect(server.asked.at(-1)).toContain(JSON.stringify({ digest: newer.digest })),
    );
    // It is gone by the next attempt: then there is nothing to look at again.
    server.request = { ...REQUEST, reason: "OFFER_CHANGED", state: "failed", step: null };
    await shows("module-change-failed");
    expect(query("module-change-again")).toBeNull();
  });

  it("says why it didn't work, and tries again", async () => {
    const server = createModuleServer();
    await render(server);
    await click("install-announcements");
    await click("module-change-confirm");
    await until(() => expect(server.asked).toHaveLength(1));
    server.request = { ...REQUEST, reason: "NOT_STARTED", state: "failed", step: null };
    await shows("module-change-failed");
    const window = required("module-change-failed");
    expect(window.querySelector("h2")?.textContent).toBe("Announcements couldn’t be installed");
    expect(window.textContent).toContain("It didn’t start, so it was taken out again.");
    expect(said("module-change-details")).toContain("NOT_STARTED");

    server.request = undefined;
    await click("module-change-again");
    await until(() => expect(server.asked).toEqual([INSTALL_CALL, INSTALL_CALL]));
    await shows("module-changing");
    server.request = { ...REQUEST, reason: "NOT_UNDONE", state: "failed", step: null };
    await shows("module-change-failed");
    expect(said("module-change-failed")).toContain(
      "The server needs help. Ask the person who looks after it.",
    );
    expect(query("module-change-again")).toBeNull();
    await click("module-change-close");
    await gone("module-change-failed");
    expect(query("install-announcements")).not.toBeNull();
    expect(document.activeElement).toBe(required("settings-discover-browse"));
  });

  describe("when the answer to asking is lost", () => {
    /** Confirms the install, and loses the answer; by then the server is as `then` leaves it. */
    const confirm = async (server: ModuleServer, then: () => void = () => undefined) => {
      await render(server);
      await click("install-announcements");
      server.refuse = { status: 502 };
      then();
      await click("module-change-confirm");
    };
    const title = (testId: string) => required(testId).querySelector("h2")?.textContent;

    it("follows an install the server is doing, which may be someone else's, and claims nothing at its end", async () => {
      const server = createModuleServer();
      await confirm(server, () => {
        server.view = { ...server.view, open: { ...REQUEST, state: "waiting", step: null } };
        server.request = { ...REQUEST, step: "checking" };
      });
      await until(() => expect(said("module-changing-step")).toBe("Checking it"));
      expect(title("module-changing")).toBe("Installing Announcements");
      installed(server);
      server.view = { ...server.view, open: null };
      await gone("module-changing");
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(said("discover-module-announcements")).toContain("Installed");
      expect(server.asked).toEqual([INSTALL_CALL]);
    });

    it("says why that install failed, and offers nothing again that this page may not have asked", async () => {
      const server = createModuleServer();
      await confirm(server, () => {
        server.view = { ...server.view, open: REQUEST };
        server.request = { ...REQUEST, reason: "NOT_STARTED", state: "failed", step: null };
      });
      server.view = { ...server.view, open: null };
      await shows("module-change-failed");
      expect(said("module-change-failed")).toContain("It didn’t start");
      expect(query("module-change-again")).toBeNull();
    });

    it("names another change of the same module as what it is", async () => {
      const open = { ...REQUEST, verb: "remove" } as const;
      const server = createModuleServer();
      await confirm(server, () => {
        server.view = { ...server.view, open };
        server.request = open;
      });
      await shows("module-changing");
      expect(title("module-changing")).toBe("Removing Announcements");
      server.view = { ...server.view, open: null };
      server.request = { ...open, state: "done", step: null };
      await gone("module-changing");
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(query("install-announcements")).not.toBeNull();
    });

    it("says it can't tell when nothing is being done: it may be over, or never have been asked", async () => {
      const server = createModuleServer();
      await confirm(server, () => installed(server));
      await shows("module-change-failed");
      expect(title("module-change-failed")).toBe("Installing Announcements");
      expect(said("module-change-failed")).toContain(
        "The server didn’t answer, so this page can’t tell whether it worked.",
      );
      // What there is now is shown behind it.
      expect(said("discover-module-announcements")).toContain("Installed");
      expect(onModulesChanged).toHaveBeenCalled();
    });

    it("asks once more when told to, and finds what is being done a little later", async () => {
      const server = createModuleServer();
      await confirm(server);
      await shows("module-change-failed");
      server.request = undefined;
      await click("module-change-again");
      await until(() => expect(server.asked).toEqual([INSTALL_CALL, INSTALL_CALL]));
      await shows("module-changing");
      server.request = { ...REQUEST, reason: "BUSY", state: "failed", step: null };
      await shows("module-change-failed");

      server.refuse = { status: 502 };
      await click("module-change-again");
      await until(() => expect(said("module-change-failed")).toContain("can’t tell"));
      // It had been asked after all.
      server.view = { ...server.view, open: REQUEST };
      server.request = REQUEST;
      await until(() => expect(said("discover-module-announcements")).toContain("Installing"));
      expect(said("module-change-failed")).toContain("can’t tell");
      await click("module-change-again");
      await shows("module-changing");
      expect(server.asked).toHaveLength(3);
      installed(server);
      server.view = { ...server.view, open: null };
      await gone("module-changing");
      expect(query("module-ready")).toBeNull();
    });
  });

  it("doesn't say it failed when the server no longer knows what was asked", async () => {
    const server = createModuleServer();
    await render(server);
    await click("install-announcements");
    await click("module-change-confirm");
    await until(() => expect(server.asked).toHaveLength(1));
    server.request = undefined;
    await shows("module-change-failed");
    const window = required("module-change-failed");
    expect(window.querySelector("h2")?.textContent).toBe("Installing Announcements");
    expect(window.textContent).toContain("This page can’t tell how it went.");
  });

  it("goes on following while where the change stands can't be read for a moment", async () => {
    const server = createModuleServer();
    await render(server, { timing: IMPATIENT });
    await click("install-announcements");
    await click("module-change-confirm");
    await until(() => expect(server.asked).toHaveLength(1));
    server.request = "unread";
    await until(() => expect(said("module-changing-step")).toBe("This takes longer than usual."));
    expect(query("module-change-failed")).toBeNull();
    server.request = { ...REQUEST, step: "starting" };
    await until(() =>
      expect(said("module-changing-step")).not.toBe("This takes longer than usual."),
    );
    installed(server);
    await shows("module-ready");
  });

  it("can be put away while the server is busy, and still says when it fails", async () => {
    const server = createModuleServer();
    await render(server, { timing: IMPATIENT });
    await click("install-announcements");
    await click("module-change-confirm");
    await until(() =>
      expect(said("module-changing-step")).toBe("The server finishes something else first."),
    );
    await click("module-change-close");
    await gone("module-changing");
    expect(said("discover-module-announcements")).toContain("Installing");

    server.request = { ...REQUEST, reason: "NO_SPACE", state: "failed", step: null };
    await shows("module-change-failed");
    expect(said("module-change-failed")).toContain("The server is too full.");
  });

  it("says when the server is away for longer than usual", async () => {
    const server = createModuleServer();
    await render(server, { timing: IMPATIENT });
    await click("install-announcements");
    await click("module-change-confirm");
    await until(() => expect(server.asked).toHaveLength(1));
    server.request = "away";
    await until(() => expect(said("module-changing-step")).toBe("This takes longer than usual."));
    installed(server);
    await shows("module-ready");
  });
});

describe("a change that was already running", () => {
  it("is found and followed, and is quiet when it is done", async () => {
    const server = createModuleServer({ open: { ...REQUEST, step: "starting" } });
    server.request = { ...REQUEST, step: "starting" };
    await render(server);
    await until(() => expect(said("discover-module-announcements")).toContain("Installing"));
    expect(query("module-changing")).toBeNull();

    installed(server);
    server.view = { ...server.view, open: null };
    await until(() => expect(said("discover-module-announcements")).toContain("Installed"));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(onModulesChanged).toHaveBeenCalledOnce();
  });

  it("is said when it fails, with nothing to try again that this page didn't ask", async () => {
    const open = { ...REQUEST, module: "countdown", verb: "remove" } as const;
    const server = createModuleServer({ open });
    server.request = {
      ...open,
      blockedBy: { id: "songs", name: "Songs" },
      reason: "REQUIRED",
      state: "failed",
      step: null,
    };
    await render(server, { view: "installed" });
    await shows("module-change-failed");
    expect(said("module-change-failed")).toContain("Countdown couldn’t be removed");
    expect(said("module-change-failed")).toContain("Songs needs it. Remove Songs first.");
    expect(query("module-change-again")).toBeNull();
  });
});

describe("the services outside a module talks to", () => {
  const services = () =>
    [...required("module-change-services").children].map((line) => [
      line.querySelector("span")?.firstChild?.textContent,
      line.querySelector("small")?.textContent,
      line.querySelector(".ek-badge")?.lastChild?.textContent,
    ]);

  it("are said before it is installed, each with what it is for", async () => {
    await render(createModuleServer({ found: [{ ...OFFER, access: [SERVICE] }] }));
    await click("install-announcements");
    expect(services()).toEqual([["Example Video", "Shows your videos.", undefined]]);
    expect(required("module-change-install").textContent).toContain("It connects to");
    // It can do nothing else that needs saying.
    expect(query("module-change-access")).toBeNull();
  });

  it("are marked before an update that adds one", async () => {
    const access = [
      ...UPDATE.access,
      { ...SERVICE, isNew: false },
      { ...SERVICE, isNew: true, name: "Example Mail", purpose: "Sends it.", service: "mail" },
    ];
    const server = withCountdown({ update: { ...UPDATE, access } });
    await render(server, { view: "installed" });
    await click("update-countdown");
    expect(services()).toEqual([
      ["Example Video", "Shows your videos.", undefined],
      ["Example Mail", "Sends it.", "New"],
    ]);
    expect(required("module-change-access").children).toHaveLength(UPDATE.access.length);
  });
});

const withCountdown = (change: object) =>
  createModuleServer({
    installed: [{ ...INSTALLED.countdown, ...change }, INSTALLED.signage],
  });

describe("updating", () => {
  const UPDATE_CALL = `POST /api/v1/module-installer/modules/countdown/update ${JSON.stringify({ digest: UPDATE.digest })}`;
  const ask = async (server: ModuleServer) => {
    await render(server, { view: "installed" });
    await click("update-countdown");
  };

  it("says what is new in what it can do, then updates to exactly that version", async () => {
    const server = withCountdown({ update: UPDATE });
    await ask(server);
    expect(said("installed-module-countdown")).toContain("Update ready");
    const window = required("module-change-update");
    expect(window.querySelector("h2")?.textContent).toBe("Update Countdown?");
    expect(
      [...required("module-change-access").children].map((line) => [
        line.querySelector("span")?.textContent,
        line.querySelector(".ek-badge")?.lastChild?.textContent,
      ]),
    ).toEqual([
      ["Read people’s names", "New"],
      ["Work with Signage", undefined],
    ]);
    const news = required("module-change-news");
    expect(news.getAttribute("href")).toBe(
      "https://github.com/example-org/countdown/releases/tag/v0.5.0",
    );
    expect([news.getAttribute("target"), news.getAttribute("rel")]).toEqual([
      "_blank",
      "noreferrer",
    ]);
    expect(said("module-change-no-way-back")).toBe(
      "You can’t go back to the old version after this update.",
    );
    expect(said("module-change-details")).toContain(UPDATE.sha256);
    expect(said("module-change-details")).toContain("Database changes");

    await click("module-change-confirm");
    await until(() => expect(server.asked).toEqual([UPDATE_CALL]));
    expect(required("module-changing").querySelector("h2")?.textContent).toBe("Updating Countdown");
    expect(said("installed-module-countdown")).toContain("Updating");
    expect(said("installed-module-countdown")).not.toContain("Update ready");
    const request = { ...REQUEST, module: "countdown", verb: "update" } as const;
    server.request = { ...request, step: "changing" };
    await until(() => expect(said("module-changing-step")).toBe("Updating it"));

    server.view = {
      ...server.view,
      installed: [{ ...INSTALLED.countdown, version: "0.5.0" }],
    };
    server.request = { ...request, state: "done", step: null };
    await gone("module-changing");
    // It simply is the new one: there is nothing to say, and nobody to give access to.
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(query("update-countdown")).toBeNull();
    expect(onModulesChanged).toHaveBeenCalledOnce();
  });

  it("claims no point of no return where the old version can be had back", async () => {
    await ask(withCountdown({ update: { ...UPDATE, back: true } }));
    expect(said("module-change-update")).toContain("Update Countdown?");
    expect(query("module-change-no-way-back")).toBeNull();
    // Nor is there anything about it to read: it is in the module's menu once it is needed.
    expect(said("module-change-update")).not.toMatch(/go back/iu);
  });

  it("says that nothing was lost when the new version didn't start, and tries again", async () => {
    const server = withCountdown({ update: UPDATE });
    await ask(server);
    await click("module-change-confirm");
    await until(() => expect(server.asked).toHaveLength(1));
    const failed = {
      ...REQUEST,
      module: "countdown",
      state: "failed",
      step: null,
      verb: "update",
    } as const;
    server.request = { ...failed, reason: "NOT_STARTED" };
    await shows("module-change-failed");
    const window = required("module-change-failed");
    expect(window.querySelector("h2")?.textContent).toBe("Countdown’s update didn’t start");
    expect(window.textContent).toContain(
      "Countdown is back on the version you had. Nothing was lost.",
    );
    server.request = undefined;
    await click("module-change-again");
    await until(() => expect(server.asked).toEqual([UPDATE_CALL, UPDATE_CALL]));

    server.request = {
      ...failed,
      blockedBy: { id: "songs", name: "Songs" },
      reason: "REQUIRED",
    };
    await until(() =>
      expect(said("module-change-failed")).toContain(
        "Songs needs the version you have. Nothing was changed.",
      ),
    );
    expect(required("module-change-failed").querySelector("h2")?.textContent).toBe(
      "Countdown couldn’t be updated",
    );
  });

  it("writes the update of a module named in the plural as one does", async () => {
    const open = { ...REQUEST, reason: "NOT_STARTED", state: "failed", verb: "update" } as const;
    const server = createModuleServer({
      installed: [{ ...INSTALLED.countdown, id: "announcements", name: "Announcements" }],
      open: { ...open, reason: null, state: "working" },
    });
    server.request = { ...open, step: null };
    await render(server, { view: "installed" });
    await shows("module-change-failed");
    expect(required("module-change-failed").querySelector("h2")?.textContent).toBe(
      "Announcements’ update didn’t start",
    );
  });

  it("shows the update again when it isn't the one that was approved", async () => {
    const server = withCountdown({ update: UPDATE });
    await ask(server);
    const newer = { ...UPDATE, digest: "e".repeat(64), version: "0.6.0" };
    server.refuse = { code: "OFFER_CHANGED", status: 409 };
    server.view = {
      ...server.view,
      installed: [{ ...INSTALLED.countdown, update: newer }],
    };
    await click("module-change-confirm");
    await shows("module-change-changed");
    expect(said("module-change-details")).toContain("0.6.0");
    await click("module-change-confirm");
    await until(() => expect(server.asked.at(-1)).toContain(newer.digest));
  });

  it("is an owner's, where the server can do it", async () => {
    for (const change of [{ owner: false }, { available: false }]) {
      const server = withCountdown({ update: UPDATE });
      server.view = { ...server.view, ...change };
      await render(server, { view: "installed" });
      expect(query("update-countdown")).toBeNull();
      await click("installed-actions-countdown");
      expect(query("switch-countdown")).not.toBeNull();
      await act(async () => root.unmount());
      root = createRoot(container);
    }
  });

  it("says when it last looked, and looks again when asked", async () => {
    const server = createModuleServer({
      completeAt: "2026-12-31T03:10:00Z",
      lookedAt: "2026-12-31T03:10:00Z",
    });
    await render(server, { view: "installed" });
    expect(said("discover-look-line")).toMatch(/^Checked for updates (today|yesterday) at \d/u);
    await click("discover-look");
    await until(() => expect(server.asked).toEqual(["POST /api/v1/module-installer/look {}"]));
    server.view = {
      ...server.view,
      installed: [{ ...INSTALLED.countdown, update: UPDATE }],
    };
    server.request = { ...REQUEST, module: null, state: "done", step: null, verb: "look" };
    await shows("update-countdown");
    // The navigation counts them.
    await until(() => expect(onModulesChanged).toHaveBeenCalledOnce());
  });
});

describe("going back to the version before an update", () => {
  const BACK_CALL = `POST /api/v1/module-installer/modules/countdown/back ${JSON.stringify({ digest: LAST_VERSION.digest })}`;
  const REQUESTED = { ...REQUEST, module: "countdown", verb: "back" } as const;
  const ask = async (server: ModuleServer) => {
    await render(server, { view: "installed" });
    await chooseFrom("countdown", "back-countdown");
  };

  it("says what is had back and that nothing is lost, then takes exactly that version", async () => {
    const server = withCountdown({ back: LAST_VERSION, version: "0.5.0" });
    await render(server, { view: "installed" });
    await click("installed-actions-countdown");
    expect(said("back-countdown")).toBe("Go back to last version");
    await click("back-countdown");
    const window = required("module-change-back");
    expect(window.querySelector("h2")?.textContent).toBe("Go back to the last version?");
    expect(window.textContent).toMatch(
      /Countdown returns to the version you had until yesterday\. Nothing you entered is lost\./u,
    );
    expect(said("module-change-confirm")).toBe("Go back");
    // It asks for nothing new and has no news; its Details name the version that comes back.
    expect(query("module-change-access")).toBeNull();
    expect(query("module-change-news")).toBeNull();
    expect(query("module-change-no-way-back")).toBeNull();
    const details = said("module-change-details");
    for (const told of [LAST_VERSION.version, LAST_VERSION.repository, LAST_VERSION.sha256]) {
      expect(details).toContain(told);
    }
    expect(details).not.toContain("Database changes");

    await click("module-change-confirm");
    await until(() => expect(server.asked).toEqual([BACK_CALL]));
    expect(required("module-changing").querySelector("h2")?.textContent).toBe(
      "Taking Countdown back",
    );
    expect(said("installed-module-countdown")).toContain("Going back");
    server.request = { ...REQUESTED, step: "changing" };
    await until(() => expect(said("module-changing-step")).toBe("Putting it back"));

    // The newer version is an update again.
    server.view = { ...server.view, installed: [{ ...INSTALLED.countdown, update: UPDATE }] };
    server.request = { ...REQUESTED, state: "done", step: null };
    await gone("module-changing");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(query("update-countdown")).not.toBeNull();
    await click("installed-actions-countdown");
    expect(query("back-countdown")).toBeNull();
    expect(onModulesChanged).toHaveBeenCalledOnce();
  });

  it.each<
    [string, Pick<ModuleBack, "accessReturns" | "accessWaits">, string | null, string | null]
  >([
    ["nobody lacks anything", { accessReturns: "none", accessWaits: false }, null, null],
    [
      "the update took access that comes back",
      { accessReturns: "all", accessWaits: false },
      "Everyone who could use it before can use it again.",
      null,
    ],
    [
      "some of that doesn't",
      { accessReturns: "part", accessWaits: false },
      "Some people can’t do everything they could before.",
      null,
    ],
    [
      "what already waited isn't given back",
      { accessReturns: "none", accessWaits: true },
      null,
      "Some access waits for review.",
    ],
    [
      "some comes back and some waits on",
      { accessReturns: "all", accessWaits: true },
      "Everyone who could use it before can use it again.",
      "Some access waits for review.",
    ],
  ])("says who can use it then before anybody decides, when %s", async (_label, access, returns, waits) => {
    const server = withCountdown({ back: { ...LAST_VERSION, ...access } });
    await ask(server);
    const note = (testId: string) => query(testId)?.textContent ?? null;
    expect([note("module-change-returns"), note("module-change-waits")]).toEqual([returns, waits]);
    expect(server.asked).toEqual([]);
  });

  it("says that nothing was lost when it didn't work, and what is there now", async () => {
    const server = withCountdown({ back: LAST_VERSION });
    await ask(server);
    await click("module-change-confirm");
    await until(() => expect(server.asked).toHaveLength(1));
    const failed = { ...REQUESTED, state: "failed", step: null } as const;
    server.request = { ...failed, reason: "NOT_STARTED" };
    await shows("module-change-failed");
    const window = required("module-change-failed");
    expect(window.querySelector("h2")?.textContent).toBe("Countdown couldn’t go back");
    expect(window.textContent).toContain(
      "It didn’t start, so Countdown is still on the newer version. Nothing was lost.",
    );
    server.request = undefined;
    await click("module-change-again");
    await until(() => expect(server.asked).toEqual([BACK_CALL, BACK_CALL]));

    server.request = { ...failed, blockedBy: { id: "songs", name: "Songs" }, reason: "REQUIRED" };
    await until(() =>
      expect(said("module-change-failed")).toContain(
        "Songs needs the version you have. Nothing was changed.",
      ),
    );
  });

  it("asks again when it isn't what was approved, and no more when there is nothing to go back to", async () => {
    const server = withCountdown({ back: LAST_VERSION });
    await ask(server);
    const other = { ...LAST_VERSION, digest: "e".repeat(64), version: "0.3.1" };
    server.refuse = { code: "OFFER_CHANGED", status: 409 };
    server.view = { ...server.view, installed: [{ ...INSTALLED.countdown, back: other }] };
    await click("module-change-confirm");
    await shows("module-change-changed");
    expect(said("module-change-changed")).toBe("This changed meanwhile. Look again.");
    expect(said("module-change-details")).toContain("0.3.1");
    await click("module-change-confirm");
    await until(() => expect(server.asked.at(-1)).toContain(other.digest));
  });

  it("is an owner's, where the server can do it", async () => {
    for (const change of [{ owner: false }, { available: false }]) {
      const server = withCountdown({ back: LAST_VERSION });
      server.view = { ...server.view, ...change };
      await render(server, { view: "installed" });
      await click("installed-actions-countdown");
      expect(query("switch-countdown")).not.toBeNull();
      expect(query("back-countdown")).toBeNull();
      await act(async () => root.unmount());
      root = createRoot(container);
    }
  });
});

describe("Installed", () => {
  const show = async (server: ModuleServer, settings = SETTINGS) => {
    await render(server, { settings, view: "installed" });
    await shows("installed-modules");
  };
  const itemsOf = async (id: string) => {
    await click(`installed-actions-${id}`);
    const items = [...container.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent,
    );
    await click(`installed-actions-${id}`);
    return items;
  };

  it("names the module that is turned off when another can't start without it", async () => {
    await show(
      createModuleServer({
        installed: [
          {
            ...INSTALLED.countdown,
            neededBy: [{ id: "songs", name: "Songs" }],
            on: false,
            state: "disabled",
          },
          { ...INSTALLED.countdown, id: "songs", name: "Songs", state: "blocked" },
        ],
      }),
    );
    expect(said("installed-module-countdown")).toContain("Off");
    expect(said("installed-module-songs")).toContain("Needs Countdown");
  });

  it("lists what is there, how it stands, and what this person can do", async () => {
    const server = createModuleServer({
      installed: [
        { ...INSTALLED.countdown, on: false, state: "disabled" },
        INSTALLED.signage,
        {
          ...INSTALLED.countdown,
          id: "songs",
          name: "Songs",
          state: "blocked",
        },
        {
          ...INSTALLED.countdown,
          id: "teams",
          name: "Teams",
          on: false,
          restartRequired: true,
        },
      ],
    });
    await show(server);
    expect(
      [...container.querySelectorAll(".ek-shell-module-row__copy")].map((row) => [
        row.querySelector("h2")?.textContent,
        row.querySelector(".ek-badge")?.lastChild?.textContent,
      ]),
    ).toEqual([
      ["Countdown", "Off"],
      ["Signage", undefined],
      ["Songs", "Can’t start"],
      ["Teams", "Off after a restart"],
    ]);
    expect(await itemsOf("signage")).toEqual(["Settings", "Who can use it", "Turn off", "Remove"]);
    expect(await itemsOf("countdown")).toEqual(["Who can use it", "Turn on", "Remove"]);
    expect(await itemsOf("teams")).toEqual(["Who can use it", "Restart now", "Turn on", "Remove"]);
    expect(await itemsOf("songs")).toEqual(["Who can use it", "Turn off", "Remove"]);

    server.view = { ...server.view, owner: false };
    await render(server, {
      revision: 1,
      settings: { ...SETTINGS, sections: ["discover"] },
      view: "installed",
    });
    await until(() => expect(server.reads()).toBeGreaterThan(1));
    expect(await itemsOf("countdown")).toEqual(["Turn on"]);
  });

  it("removes a module, saying what is kept", async () => {
    const server = createModuleServer();
    await show(server);
    await chooseFrom("countdown", "remove-countdown");
    const window = required("module-change-remove");
    expect(window.querySelector("h2")?.textContent).toBe("Remove Countdown?");
    expect(window.textContent).toContain(
      "What you wrote is kept, and comes back if you install it again.",
    );
    await click("module-change-confirm");
    await until(() =>
      expect(server.asked).toEqual(["POST /api/v1/module-installer/modules/countdown/remove {}"]),
    );
    expect(said("installed-module-countdown")).toContain("Removing");
    server.view = { ...server.view, installed: [INSTALLED.signage] };
    server.request = { ...REQUEST, module: "countdown", state: "done", step: null, verb: "remove" };
    await gone("module-changing");
    expect(query("installed-module-countdown")).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(required("settings-discover-installed"));
  });

  it("doesn't remove one that others need, and names them", async () => {
    const server = createModuleServer();
    await show(server);
    await chooseFrom("signage", "remove-signage");
    const window = required("module-change-blocked");
    expect(window.querySelector("h2")?.textContent).toBe("Signage can’t be removed yet");
    expect(window.textContent).toContain("Countdown needs it. Remove Countdown first.");
    expect(query("module-change-confirm")).toBeNull();
    await click("module-change-close");
    await gone("module-change-blocked");
    expect(server.asked).toEqual([]);
  });

  it("turns one off: what stops with it, then the decision, then the restart", async () => {
    const server = createModuleServer();
    await show(server);
    await chooseFrom("signage", "switch-signage");
    const window = required("module-change-off");
    expect(window.querySelector("h2")?.textContent).toBe("Turn off Signage?");
    expect(window.textContent).toContain("Countdown needs it and stops too.");
    expect(said("module-change-away")).toBe(
      "The Dashboard will be away for a moment. Screens stop showing it.",
    );
    await click("module-change-confirm");
    await until(() =>
      expect(server.asked).toEqual([
        'PUT /api/v1/module-lifecycle/signage/enabled {"enabled":false}',
        "POST /api/v1/module-installer/modules/signage/restart {}",
      ]),
    );
    expect(said("installed-module-signage")).toContain("Turning off");
    server.view = {
      ...server.view,
      installed: [{ ...INSTALLED.signage, on: false, state: "disabled" }],
    };
    server.request = { ...REQUEST, module: "signage", state: "done", step: null, verb: "restart" };
    await gone("module-changing");
    expect(said("installed-module-signage")).toContain("Off");
  });

  it("keeps a decision that is still to take effect, finishes it, or takes it back", async () => {
    const server = createModuleServer();
    await show(server);
    await chooseFrom("countdown", "switch-countdown");
    await click("module-change-confirm");
    await until(() => expect(server.asked).toHaveLength(2));
    server.request = {
      ...REQUEST,
      module: "countdown",
      reason: "BUSY",
      state: "failed",
      step: null,
      verb: "restart",
    };
    await shows("module-change-failed");
    expect(said("module-change-failed")).toContain("Countdown couldn’t be turned off");
    await click("module-change-close");
    expect(said("installed-module-countdown")).toContain("Off after a restart");

    server.request = undefined;
    await chooseFrom("countdown", "restart-countdown");
    expect(said("module-change-off")).toContain("The Dashboard will be away for a moment.");
    await click("module-change-cancel");

    await chooseFrom("countdown", "switch-countdown");
    // It still runs, so nothing has to start again.
    expect(query("module-change-away")).toBeNull();
    expect(query("module-change-later")).toBeNull();
    await click("module-change-confirm");
    await gone("module-changing");
    expect(server.asked.slice(2)).toEqual([
      'PUT /api/v1/module-lifecycle/countdown/enabled {"enabled":true}',
    ]);
    expect(said("installed-module-countdown")).not.toContain("after a restart");
  });

  it("only keeps the decision where the server can't be asked to start again", async () => {
    const server = createModuleServer({ available: false, found: [] });
    await show(server);
    await chooseFrom("countdown", "switch-countdown");
    expect(said("module-change-later")).toBe("It takes effect when the server starts again.");
    await click("module-change-confirm");
    await gone("module-changing");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(said("installed-module-countdown")).toContain("Off after a restart");
  });

  it("leads to Discover when there is nothing", async () => {
    await render(createModuleServer({ installed: [] }), { view: "installed" });
    const page = required("settings-discover-installed");
    expect(page.textContent).toContain("No modules yet");
    await act(async () => page.querySelector<HTMLElement>(".ek-message button")?.click());
    expect(history.pathname()).toBe("/settings/discover");
  });
});

describe("a module that an update of the system left behind", () => {
  const announcements = { id: "announcements", name: "Announcements", version: "0.0.9" };
  const waiting = (found: object | null) =>
    createModuleServer({
      found: [],
      installed: [INSTALLED.signage],
      left: [{ ...announcements, found }],
    });
  const row = () => required("installed-module-announcements");
  const badge = () => row().querySelector(".ek-badge")?.lastChild?.textContent;

  it.each<[string, object | null]>([
    ["Waiting for its own update", null],
    ["Waiting for its own update", { ...announcements, state: "needs-release" }],
    ["Needs a system update", { ...announcements, state: "needs-platform" }],
    [
      "Needs People first",
      { ...announcements, needs: [{ id: "people", name: "People" }], state: "needs-module" },
    ],
  ])("is still there, and says “%s”", async (text, found) => {
    const server = waiting(found);
    await render(server, { view: "installed" });
    expect(
      [...container.querySelectorAll(".ek-shell-module-row h2")].map((name) => name.textContent),
    ).toEqual(["Announcements", "Signage"]);
    expect(badge()).toBe(text);
    expect(query("update-announcements")).toBeNull();

    await render(server);
    await shows("discover-module-announcements");
    expect(
      required("discover-module-announcements").querySelector(".ek-shell-module-card__end")
        ?.textContent,
    ).toBe(text);
  });

  it("is updated once there is a version for it, and then says who can use it", async () => {
    const server = waiting({ ...OFFER, accessReturns: "all" });
    await render(server, { view: "installed" });
    expect(badge()).toBe("Update ready");
    await click("update-announcements");
    const window = required("module-change-return");
    expect(window.querySelector("h2")?.textContent).toBe("Update Announcements?");
    expect(said("module-change-confirm")).toBe("Update");
    expect(required("module-change-news").getAttribute("href")).toBe(
      "https://github.com/example-org/announcements/releases/tag/v0.1.0",
    );
    expect(said("module-change-access")).toBe("Store filesWork with Signage");
    expect(said("module-change-returns")).toBe(
      "Everyone who could use it before can use it again.",
    );
    expect(query("module-change-no-way-back")).toBeNull();

    await click("module-change-confirm");
    await until(() => expect(server.asked).toEqual([INSTALL_CALL]));
    expect(required("module-changing").querySelector("h2")?.textContent).toBe(
      "Updating Announcements",
    );
    expect(row().textContent).toContain("Updating");
    server.request = { ...REQUEST, step: "changing" };
    await until(() => expect(said("module-changing-step")).toBe("Updating it"));

    installed(server, { accessGiven: true });
    server.view = { ...server.view, left: [] };
    await shows("module-ready");
    expect(required("module-ready").querySelector("h2")?.textContent).toBe(
      "Announcements is ready",
    );
    expect(badge()).toBeUndefined();
  });

  it("is off again when that version didn't start, with nothing lost", async () => {
    const server = waiting(OFFER);
    await render(server, { view: "installed" });
    await click("update-announcements");
    await click("module-change-confirm");
    await until(() => expect(server.asked).toHaveLength(1));
    server.request = { ...REQUEST, reason: "NOT_STARTED", state: "failed", step: null };
    await shows("module-change-failed");
    expect(required("module-change-failed").querySelector("h2")?.textContent).toBe(
      "Announcements couldn’t be updated",
    );
    expect(said("module-change-failed")).toContain(
      "It didn’t start, so Announcements is off again. Nothing was lost.",
    );
  });

  it("shows the update again when it isn't the one that was approved", async () => {
    const server = waiting(OFFER);
    await render(server, { view: "installed" });
    await click("update-announcements");
    server.refuse = { code: "OFFER_CHANGED", status: 409 };
    server.view = {
      ...server.view,
      left: [{ ...announcements, found: { ...OFFER, digest: "f".repeat(64), version: "0.2.0" } }],
    };
    await click("module-change-confirm");
    await shows("module-change-changed");
    expect(required("module-change-return").textContent).toContain("0.2.0");
  });

  it("is found being updated by a page that is opened meanwhile", async () => {
    const server = waiting(OFFER);
    server.request = REQUEST;
    server.view = { ...server.view, open: REQUEST };
    await render(server, { view: "installed" });
    await until(() => expect(row().textContent).toContain("Updating"));
  });

  it("can be removed, which takes nobody away", async () => {
    const server = waiting(null);
    await render(server, { view: "installed" });
    await click("installed-actions-announcements");
    expect(
      [...container.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
    ).toEqual(["Remove"]);
    await click("remove-announcements");
    const window = required("module-change-remove");
    expect(window.textContent).toContain("What you wrote is kept");
    expect(query("module-change-away")).toBeNull();
    expect(query("module-change-later")).toBeNull();
    await click("module-change-confirm");
    await until(() =>
      expect(server.asked).toEqual([
        "POST /api/v1/module-installer/modules/announcements/remove {}",
      ]),
    );
    server.view = { ...server.view, left: [] };
    server.request = { ...REQUEST, state: "done", step: null, verb: "remove" };
    await gone("module-changing");
    expect(query("installed-module-announcements")).toBeNull();
  });

  it("is an owner's to update or remove", async () => {
    const server = waiting(OFFER);
    server.view = { ...server.view, installed: [], owner: false };
    await render(server, { view: "installed" });
    expect(badge()).toBe("Update ready");
    expect(query("update-announcements")).toBeNull();
    expect(query("installed-actions-announcements")).toBeNull();
  });
});

describe("what can't be read", () => {
  it("is retried, and is said to be someone else's when it is", async () => {
    const server = createModuleServer();
    server.request = "away";
    await render(server);
    expect(container.textContent).toContain("Modules could not be loaded");
    server.request = undefined;
    await click("modules-retry");
    await shows("discover-modules");

    // Back from being away: read again, while what is shown stays.
    const reads = server.reads();
    await render(server, { revision: 1 });
    await until(() => expect(server.reads()).toBe(reads + 1));
  });
});
