import { MODULE_UI_ABI_VERSION, type ModuleUiHostContext } from "@ekklesia/module-ui-sdk";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory, type MemoryHostHistory } from "../src/browser/host-history.js";
import { createMemoryHostViewport, type MemoryHostViewport } from "../src/browser/host-viewport.js";
import {
  createLocalNavigationExpansion,
  createMemoryNavigationExpansion,
  NAVIGATION_EXPANSION_KEY,
  type NavigationExpansionPreference,
  parseCollapsedGroups,
} from "../src/browser/navigation-expansion.js";
import { createMemorySidebarPreference } from "../src/browser/sidebar-preference.js";
import { HostProtocolError, parseDashboardNavigation } from "../src/host-protocol.js";
import { isolatedText } from "./support/isolated-dom.js";
import {
  CHURCH_GROUPS,
  CHURCH_MODULES,
  type FakeGroup,
  type NavigationPlatform,
  navigationPlatform,
} from "./support/navigation-platform.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Administrator-owned navigation groups in the sidebar, the collapsed rail, and the phone drawer
 * (ADR 0067). Three levels — group, module, the module's own page — each drawn and announced as
 * what it is; whether a group is open is this browser's choice; and nothing about a group is ever
 * part of an address.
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
  window.localStorage.clear();
});

interface Rendered {
  readonly history: MemoryHostHistory;
  readonly viewport: MemoryHostViewport;
  readonly platform: NavigationPlatform;
  readonly expansion: NavigationExpansionPreference;
}

async function render(
  options: {
    readonly path?: string;
    readonly compact?: boolean;
    readonly collapsed?: boolean;
    readonly groups?: readonly FakeGroup[];
    readonly expansion?: NavigationExpansionPreference;
    readonly history?: MemoryHostHistory;
  } = {},
): Promise<Rendered> {
  const history = options.history ?? createMemoryHostHistory(options.path ?? "/");
  const viewport = createMemoryHostViewport(options.compact ?? false);
  const platform = navigationPlatform({
    groups: options.groups ?? CHURCH_GROUPS,
    modules: CHURCH_MODULES,
  });
  const expansion = options.expansion ?? createMemoryNavigationExpansion();
  await act(async () => {
    root.render(
      <HostApp
        config={{ apiBaseUrl, fetch: platform.fetch }}
        history={history}
        importModule={async (url) => {
          const id = /\/module-ui\/([^/]+)\//u.exec(url)?.[1] ?? "unknown";
          return {
            default: {
              abi: MODULE_UI_ABI_VERSION,
              id,
              mount(element: Element, context: ModuleUiHostContext) {
                element.textContent = `${context.moduleId} mounted`;
              },
              version: "0.1.0",
            },
          };
        }}
        navigationExpansion={expansion}
        sidebarPreference={createMemorySidebarPreference(
          options.collapsed ? "collapsed" : undefined,
        )}
        viewport={viewport}
      />,
    );
  });
  await settle();
  return { expansion, history, platform, viewport };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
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

async function key(element: Element, name: string): Promise<void> {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name }),
    );
  });
}

const current = () =>
  [...container.querySelectorAll('[aria-current="page"]')].map(
    (element) => (element as HTMLElement).dataset.testid,
  );

const toggle = (groupId: string) => required(`group-toggle-${groupId}`);

/** "All modules": the administrator's arrangement again, at the same address (ADR 0068). */
const showAllModules = () => click(required("navigation-all-modules"));

describe("the expanded sidebar's three levels", () => {
  it("draws Overview, each group with its modules inside it, the module on its own, then Settings", async () => {
    await render();

    const top = [...required("module-navigation").children].map(
      (item) => item.getAttribute("data-testid") ?? item.querySelector("a")?.textContent,
    );
    expect(top).toEqual(["group-presentation", "group-people-ministry", "Media"]);
    expect(
      [...required("group-members-presentation").querySelectorAll("a")].map(
        (link) => link.textContent,
      ),
    ).toEqual(["Signage", "Announcements", "Bible", "Games"]);
    expect(
      [...required("group-members-people-ministry").querySelectorAll("a")].map(
        (link) => link.textContent,
      ),
    ).toEqual(["People", "Scheduling", "Check-In"]);
    expect(query("select-settings")).not.toBeNull();
  });

  it("makes a group a disclosure button with its icon, never a link with an address", async () => {
    await render();

    const group = toggle("presentation");
    expect(group.tagName).toBe("BUTTON");
    expect(group.hasAttribute("href")).toBe(false);
    expect(group.getAttribute("aria-expanded")).toBe("true");
    expect(group.getAttribute("aria-controls")).toBe(required("group-members-presentation").id);
    expect(group.querySelector("svg")?.dataset.icon).toBe("group:presentation");
    expect(group.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    // A group with no icon of its own is the generic folder.
    expect(toggle("people-ministry").querySelector("svg")?.dataset.icon).toBe("group");
    expect(
      toggle("people-ministry").querySelector("svg")?.classList.contains("lucide-folder"),
    ).toBe(true);
  });

  it("lists a module's pages only in its own navigation, never beneath it in its group", async () => {
    await render({ path: "/signage/timelines" });

    // Inside Signage the sidebar is Signage's: no groups, no sibling modules (ADR 0068). Its landing
    // view comes first, then its pages (ADR 0069).
    const pages = required("module-subnavigation-signage");
    expect([...pages.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "Signage",
      "Channels",
      "Timelines",
      "Playback",
    ]);
    expect(query("module-navigation")).toBeNull();
    expect(container.querySelector('[data-testid^="group-"]')).toBeNull();
    // Pages have no icon of their own.
    expect(pages.querySelector("svg")).toBeNull();

    await showAllModules();

    // The arrangement is back, at the same address, with Signage inside its group and no pages.
    expect(query("module-subnavigation-signage")).toBeNull();
    expect(required("group-members-presentation").contains(required("select-signage"))).toBe(true);
  });

  it("marks the page, its module, and its group each as what it is, with one current page", async () => {
    await render({ path: "/signage/timelines" });

    expect(current()).toEqual(["select-signage-timelines"]);
    // The module's name is a header, not an item: it is never the page's "parent", and its landing
    // entry is not selected while a page is.
    expect(required("module-navigation-title").dataset.navAncestor).toBeUndefined();
    expect(required("select-signage").dataset.navAncestor).toBeUndefined();
    expect(required("select-signage").getAttribute("aria-current")).toBeNull();
    expect(required("select-signage-timelines").dataset.navLevel).toBe("child");

    await showAllModules();

    // In the arrangement the module is the open place, with its group as its ancestor.
    expect(current()).toEqual(["select-signage"]);
    expect(toggle("presentation").dataset.navGroupState).toBe("ancestor");
    expect(toggle("people-ministry").dataset.navGroupState).toBeUndefined();
  });

  it("marks the module itself on its landing view, with its group as its ancestor", async () => {
    await render({ path: "/signage" });

    expect(current()).toEqual(["select-signage"]);
    await showAllModules();
    expect(current()).toEqual(["select-signage"]);
    expect(toggle("presentation").dataset.navGroupState).toBe("ancestor");
  });

  it("marks nothing in any group for a module in no group", async () => {
    // A module with no pages never leaves the global navigation, so no back arrow is involved.
    await render({ path: "/media" });

    expect(current()).toEqual(["select-media"]);
    expect(toggle("presentation").dataset.navGroupState).toBeUndefined();
    expect(toggle("people-ministry").dataset.navGroupState).toBeUndefined();
  });

  it("looks exactly as it always has with no groups: modules as top-level items, no folders", async () => {
    await render({ groups: [] });

    expect(container.querySelector('[data-testid^="group-toggle-"]')).toBeNull();
    expect(
      [...required("module-navigation").querySelectorAll(":scope > li > a")].map(
        (link) => link.textContent,
      ),
    ).toEqual(CHURCH_MODULES.map((module) => module.name));
  });
});

describe("addresses never include a group", () => {
  it("links every module and page at its own address, whichever group it is in", async () => {
    await render({ path: "/signage" });

    expect(required("select-signage").getAttribute("href")).toBe("/signage");
    expect(required("select-signage-timelines").getAttribute("href")).toBe("/signage/timelines");
    for (const link of container.querySelectorAll("nav a")) {
      expect(link.getAttribute("href"), link.textContent ?? "").not.toMatch(
        /presentation|people-ministry|group/u,
      );
    }

    await showAllModules();

    expect(required("select-signage").getAttribute("href")).toBe("/signage");
    expect(required("select-people").getAttribute("href")).toBe("/people");
    for (const link of container.querySelectorAll("nav a")) {
      expect(link.getAttribute("href"), link.textContent ?? "").not.toMatch(
        /presentation|people-ministry|group/u,
      );
    }
  });

  it("opens a deep link to a grouped module's page, and Back and Forward walk it", async () => {
    const { history } = await render({ path: "/signage/timelines" });

    expect(isolatedText(query("module-container"))).toBe("signage mounted");
    await click(required("select-signage-channels"));
    expect(history.pathname()).toBe("/signage/channels");
    await act(async () => {
      history.go(-1);
    });
    expect(history.pathname()).toBe("/signage/timelines");
    expect(current()).toEqual(["select-signage-timelines"]);
  });

  it("keeps a module's address when an administrator moves it to another group", async () => {
    const history = createMemoryHostHistory("/signage/timelines");
    await render({ history });
    expect(required("select-signage-timelines").getAttribute("href")).toBe("/signage/timelines");

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render({
      groups: [
        { id: "presentation", label: "Presentation", modules: ["announcements"] },
        { id: "media-group", label: "Media", modules: ["signage"] },
      ],
      history,
    });

    expect(history.pathname()).toBe("/signage/timelines");
    expect(required("select-signage-timelines").getAttribute("href")).toBe("/signage/timelines");
    expect(current()).toEqual(["select-signage-timelines"]);
    await showAllModules();
    expect(required("group-members-media-group").contains(required("select-signage"))).toBe(true);
    expect(history.pathname()).toBe("/signage/timelines");
  });
});

describe("opening and folding groups — this browser's own choice", () => {
  it("folds a group shut and opens it again, telling assistive technology which", async () => {
    const { expansion, platform } = await render();

    await click(toggle("presentation"));

    expect(toggle("presentation").getAttribute("aria-expanded")).toBe("false");
    expect(required("group-members-presentation").hidden).toBe(true);
    expect(expansion.readCollapsed()).toEqual(new Set(["presentation"]));
    await click(toggle("presentation"));
    expect(toggle("presentation").getAttribute("aria-expanded")).toBe("true");
    expect(required("group-members-presentation").hidden).toBe(false);
    // Folding a group is never written to the installation's navigation.
    expect(platform.writes()).toEqual([]);
  });

  it("remembers folded groups in this browser's own storage across a reload", async () => {
    await render({ expansion: createLocalNavigationExpansion(window.localStorage) });
    await click(toggle("people-ministry"));
    expect(JSON.parse(window.localStorage.getItem(NAVIGATION_EXPANSION_KEY) ?? "null")).toEqual([
      "people-ministry",
    ]);

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render({ expansion: createLocalNavigationExpansion(window.localStorage) });

    expect(toggle("people-ministry").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("presentation").getAttribute("aria-expanded")).toBe("true");
  });

  it("opens a folded group when a deep link lands inside it, so the open page is never hidden", async () => {
    const expansion = createMemoryNavigationExpansion(["presentation"]);
    await render({ expansion, path: "/signage/timelines" });
    await showAllModules();

    expect(toggle("presentation").getAttribute("aria-expanded")).toBe("true");
    expect(current()).toEqual(["select-signage"]);
    expect(expansion.readCollapsed().has("presentation")).toBe(false);
  });

  it("opens the group of a module reached any other way, too", async () => {
    const expansion = createMemoryNavigationExpansion(["people-ministry"]);
    const { history } = await render({ expansion, path: "/" });

    await act(async () => {
      history.push("/people");
    });

    expect(toggle("people-ministry").getAttribute("aria-expanded")).toBe("true");
  });

  it("lets a group be folded around the open page, which it then says it holds", async () => {
    await render({ path: "/signage/timelines" });
    await showAllModules();

    await click(toggle("presentation"));

    expect(toggle("presentation").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("presentation").dataset.navGroupState).toBe("contains-current");
    expect(toggle("presentation").textContent).toContain("contains the current page");
    // Nothing visible is marked current any more, and nothing hidden pretends to be.
    expect(
      [...container.querySelectorAll('[aria-current="page"]')].every(
        (element) => element.closest("[hidden]") !== null,
      ),
    ).toBe(true);
  });

  it("reads nothing but well-formed group ids from storage", () => {
    expect(parseCollapsedGroups('["presentation","people-ministry"]')).toEqual(
      new Set(["presentation", "people-ministry"]),
    );
    for (const stored of [null, "", "not json", "{}", '"presentation"', '[1,"Bad Id","<x>"]']) {
      expect(parseCollapsedGroups(stored), String(stored)).toEqual(new Set());
    }
    expect(
      parseCollapsedGroups(JSON.stringify(Array.from({ length: 100 }, (_, i) => `g-${i}`))).size,
    ).toBe(64);
  });

  it("keeps working when storage throws", async () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    await render({ expansion: createLocalNavigationExpansion(broken) });

    await click(toggle("presentation"));

    expect(toggle("presentation").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("the collapsed rail", () => {
  it("draws each group as one centred icon, and every module in no group as its own", async () => {
    await render({ collapsed: true });

    const items = [...required("module-navigation").children].map(
      (item) => item.getAttribute("data-testid") ?? item.querySelector("a")?.dataset.testid,
    );
    expect(items).toEqual(["group-presentation", "group-people-ministry", "select-media"]);
    // Grouped modules are a menu away, not loose icons pretending the group isn't there.
    expect(query("select-signage")).toBeNull();
    expect(query("select-people")).toBeNull();
    // Every rail item, a group included, leaves its geometry to the stylesheet that centres it.
    for (const element of [toggle("presentation"), required("select-media")]) {
      expect(element.classList.contains("ek-shell-nav-item"), element.dataset.testid).toBe(true);
      expect(element.style.justifyContent, element.dataset.testid).toBe("");
      expect(element.style.padding, element.dataset.testid).toBe("");
    }
    expect(toggle("presentation").getAttribute("aria-haspopup")).toBe("menu");
  });

  it("names a group by its tooltip on hover and keyboard focus", async () => {
    await render({ collapsed: true });

    await act(async () => {
      toggle("presentation").focus();
    });

    expect(required("nav-tooltip").textContent).toBe("Presentation");
    expect(toggle("presentation").textContent).toBe("Presentation");
  });

  it("opens a menu of the group's modules, focused on the first, without expanding the sidebar", async () => {
    await render({ collapsed: true });

    await click(toggle("presentation"));

    const flyout = required("group-flyout-presentation");
    const items = [...flyout.querySelectorAll('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      "Signage",
      "Announcements",
      "Bible",
      "Games",
    ]);
    expect(document.activeElement).toBe(items[0]);
    expect(toggle("presentation").getAttribute("aria-expanded")).toBe("true");
    expect(flyout.querySelector('[role="menu"]')?.getAttribute("aria-labelledby")).toBe(
      toggle("presentation").id,
    );
    expect(required("host-sidebar").dataset.sidebar).toBe("collapsed");
    expect(query("nav-tooltip")).toBeNull();
  });

  it("moves through the menu by keyboard, and Escape returns to the group", async () => {
    await render({ collapsed: true });
    await key(toggle("presentation"), "ArrowDown");
    const items = [
      ...required("group-flyout-presentation").querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];

    await key(items[0] as HTMLElement, "ArrowDown");
    expect(document.activeElement).toBe(items[1]);
    await key(items[1] as HTMLElement, "End");
    expect(document.activeElement).toBe(items[3]);
    await key(items[3] as HTMLElement, "ArrowDown");
    expect(document.activeElement).toBe(items[0]);
    await key(items[0] as HTMLElement, "Escape");

    expect(query("group-flyout-presentation")).toBeNull();
    expect(document.activeElement).toBe(toggle("presentation"));
  });

  it("opens a module from the menu, closes it, and stays collapsed", async () => {
    const { history } = await render({ collapsed: true });
    await click(toggle("presentation"));

    await click(required("group-flyout-presentation-bible"));

    expect(history.pathname()).toBe("/bible");
    expect(query("group-flyout-presentation")).toBeNull();
    expect(required("host-sidebar").dataset.sidebar).toBe("collapsed");
    // Bible declares no pages, so the rail keeps its groups; the one holding Bible says so.
    expect(query("navigation-all-modules")).toBeNull();
    expect(toggle("presentation").dataset.navGroupState).toBe("contains-current");
    expect(toggle("presentation").textContent).toContain("contains the current page");
  });

  it("marks the open module in the group's menu", async () => {
    await render({ collapsed: true, path: "/signage/timelines" });
    await showAllModules();
    await click(toggle("presentation"));

    expect(required("group-flyout-presentation-signage").getAttribute("aria-current")).toBe("page");
    expect(required("group-flyout-presentation-bible").getAttribute("aria-current")).toBeNull();
  });

  it("closes the menu on a press outside it, leaving everything else alone", async () => {
    await render({ collapsed: true });
    await click(toggle("presentation"));

    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });

    expect(query("group-flyout-presentation")).toBeNull();
  });
});

describe("the phone drawer", () => {
  it("shows the same navigation as the sidebar, from the same arrangement", async () => {
    await render({ compact: true, path: "/signage/timelines" });

    await click(required("mobile-navigation-trigger"));
    const drawer = required("navigation-drawer");

    // Inside Signage: Signage's own pages, with a way back to every module.
    expect(drawer.querySelector('[data-testid="module-subnavigation-signage"]')).not.toBeNull();
    expect(drawer.querySelector('[data-testid^="group-toggle-"]')).toBeNull();
    expect(current()).toEqual(["select-signage-timelines"]);

    await showAllModules();

    // All modules: the groups, from the same arrangement, with a large touch target.
    expect(drawer.querySelector('[data-testid="group-toggle-presentation"]')).not.toBeNull();
    expect(drawer.querySelector('[data-testid="module-subnavigation-signage"]')).toBeNull();
    expect(current()).toEqual(["select-signage"]);
    expect(query("navigation-drawer")).not.toBeNull();
    expect(toggle("presentation").style.minHeight).toBe("var(--ekklesia-control-height-lg)");
  });

  it("folds a group without closing the drawer, and the sidebar follows the same choice", async () => {
    const { viewport } = await render({ compact: true });
    await click(required("mobile-navigation-trigger"));

    await click(toggle("people-ministry"));

    expect(query("navigation-drawer")).not.toBeNull();
    expect(toggle("people-ministry").getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      viewport.setCompact(false);
    });
    expect(toggle("people-ministry").getAttribute("aria-expanded")).toBe("false");
  });

  it("closes once a page is chosen inside a group", async () => {
    const { history } = await render({ compact: true });
    await click(required("mobile-navigation-trigger"));

    await click(required("select-scheduling"));

    expect(history.pathname()).toBe("/scheduling");
    expect(query("navigation-drawer")).toBeNull();
  });

  it("keeps its long list in its own scroll region, so it can scroll on a phone", async () => {
    await render({ compact: true, path: "/signage/playback" });
    await click(required("mobile-navigation-trigger"));
    await showAllModules();

    const scroll = required("navigation-drawer-scroll");
    expect(scroll.contains(required("group-members-people-ministry"))).toBe(true);
    expect(scroll.querySelectorAll("a").length).toBeGreaterThanOrEqual(CHURCH_MODULES.length + 1);
    expect(document.documentElement.style.overflow).toBe("hidden");
  });
});

describe("the navigation's group icons on the wire", () => {
  it("accepts an icon name or none, and refuses anything that is not a name", () => {
    const group = (icon: unknown) => ({
      groups: [{ icon, id: "g", label: "G", modules: [], order: 0 }],
      ungrouped: [],
    });

    expect(parseDashboardNavigation(group("presentation")).groups[0]?.icon).toBe("presentation");
    expect(parseDashboardNavigation(group(null)).groups[0]?.icon).toBeUndefined();
    // A well-formed name this Dashboard cannot draw is drawn as the folder, never refused — the same
    // rule as a module's own icon (ADR 0063).
    expect(parseDashboardNavigation(group("not-drawable-here")).groups[0]?.icon).toBe(
      "not-drawable-here",
    );
    for (const icon of ["<svg/>", "Folder", "https://example.test/x.svg", 7, { name: "folder" }]) {
      expect(() => parseDashboardNavigation(group(icon)), JSON.stringify(icon)).toThrow(
        HostProtocolError,
      );
    }
  });
});
