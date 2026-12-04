import { MODULE_UI_ABI_VERSION, type ModuleUiHostContext } from "@ekklesia/module-ui-sdk";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory, type MemoryHostHistory } from "../src/browser/host-history.js";
import { createMemoryHostViewport } from "../src/browser/host-viewport.js";
import { SHELL_STYLESHEET } from "../src/browser/shell-styles.js";
import { createMemorySidebarPreference } from "../src/browser/sidebar-preference.js";
import { isolatedText } from "./support/isolated-dom.js";
import {
  type FakeGroup,
  type FakeModule,
  type NavigationPlatform,
  navigationPlatform,
} from "./support/navigation-platform.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Module-focused Dashboard navigation (ADR 0068, refined by ADR 0069): a module that declares pages
 * gets its own sidebar — a non-interactive header, its landing view as the first selectable entry,
 * then its pages — and the back arrow brings back the administrator's arrangement (ADR 0067) without
 * leaving the page. A module that declares none is one page, opened and selected in the global
 * navigation. Driven through the real `HostApp`, so the router, the sidebar, the rail, and the drawer
 * are the real ones.
 */

const apiBaseUrl = "https://ekklesia.example.test";

/** A manifest v9 module declaring several pages — the fixture every focused-navigation test uses. */
const SIGNAGE: FakeModule = {
  icon: "monitor-play",
  id: "signage",
  settings: true,
  name: "Signage",
  landingIcon: "play",
  landingLabel: "Playback",
  pages: [
    { icon: "calendar", id: "timelines", label: "Timelines", path: "timelines" },
    { icon: "image", id: "images", label: "Images", path: "images" },
    { icon: "monitor", id: "displays", label: "Displays", path: "displays" },
    { icon: "plug", id: "providers", label: "Providers", path: "providers" },
  ],
};

/** A manifest v9 module with pages that declares no landing label and no icons, as every module released
 * before ADR 0069 does: its landing view is called by the module's name, and its entries are text. */
const LIBRARY: FakeModule = {
  icon: "library",
  id: "library",
  name: "Library",
  pages: [
    { id: "books", label: "Books", path: "books" },
    { id: "authors", label: "Authors", path: "authors" },
  ],
};

const MODULES: readonly FakeModule[] = [
  SIGNAGE,
  LIBRARY,
  // Single-page modules: manifest v8, or v9 without pages. One has Settings, which does not make it a
  // module with pages.
  { id: "announcements", name: "Announcements", settings: true },
  { id: "bible", name: "Bible" },
  { id: "people", name: "People" },
  { id: "scheduling", name: "Scheduling" },
  { id: "archive", name: "Archive", state: "disabled" },
];

/** Library is in no group; the rest are arranged by the administrator. */
const GROUPS: readonly FakeGroup[] = [
  { id: "presentation", label: "Presentation", modules: ["signage", "announcements", "bible"] },
  { id: "people-ministry", label: "People & Ministry", modules: ["people", "scheduling"] },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  beginSteps();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await endSteps(() => root.unmount());
  container.remove();
});

interface Rendered {
  readonly history: MemoryHostHistory;
  readonly platform: NavigationPlatform;
  readonly mounted: string[];
  readonly unmounted: string[];
  readonly viewport: ReturnType<typeof createMemoryHostViewport>;
}

async function render(
  path: string,
  options: { readonly compact?: boolean; readonly collapsed?: boolean } = {},
): Promise<Rendered> {
  const history = createMemoryHostHistory(path);
  const viewport = createMemoryHostViewport(options.compact ?? false);
  const platform = navigationPlatform({ groups: GROUPS, modules: MODULES });
  const mounted: string[] = [];
  const unmounted: string[] = [];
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
              mount(element: Element, _context: ModuleUiHostContext) {
                mounted.push(id);
                element.textContent = `${id} mounted`;
                return () => {
                  unmounted.push(id);
                };
              },
              version: "0.1.0",
            },
          };
        }}
        sidebarPreference={createMemorySidebarPreference(
          options.collapsed ? "collapsed" : undefined,
        )}
        viewport={viewport}
      />,
    );
  });
  await settle();
  return { history, mounted, platform, unmounted, viewport };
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

const navLabels = () =>
  [...container.querySelectorAll("nav a")].map((link) => link.textContent?.trim());

const current = () =>
  [...container.querySelectorAll('nav [aria-current="page"]')].map(
    (element) => (element as HTMLElement).dataset.testid,
  );

const context = () => required("host-sidebar").querySelector("nav")?.dataset.navContext;

describe("entering a module that declares pages", () => {
  it("replaces the global list with the module's own navigation when it is chosen", async () => {
    const { history } = await render("/");
    expect(context()).toBe("global");
    expect(query("navigation-all-modules")).toBeNull();

    await click(required("select-signage"));

    expect(history.pathname()).toBe("/signage");
    expect(context()).toBe("module");
    expect(navLabels()).toEqual([
      "Playback",
      "Timelines",
      "Images",
      "Displays",
      "Providers",
      "Settings",
    ]);
  });

  it("lists the landing view first, then the declared pages in manifest order, and no sibling", async () => {
    await render("/signage");

    expect(
      [...required("module-subnavigation-signage").querySelectorAll("a")].map((a) => a.textContent),
    ).toEqual(["Playback", "Timelines", "Images", "Displays", "Providers"]);
    for (const hidden of ["select-overview", "select-bible", "select-people", "select-archive"]) {
      expect(query(hidden), hidden).toBeNull();
    }
    expect(container.querySelector('[data-testid^="group-"]')).toBeNull();
    expect(query("module-navigation")).toBeNull();
  });

  it("keeps every entry at its canonical address: the landing view is /<module-id>, not a page", async () => {
    await render("/signage");

    expect(
      [...required("module-subnavigation-signage").querySelectorAll("a")].map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual([
      "/signage",
      "/signage/timelines",
      "/signage/images",
      "/signage/displays",
      "/signage/providers",
    ]);
  });

  it("labels the landing view with the module's landingLabel, and uses the module's name without one", async () => {
    await render("/signage");
    expect(required("select-signage").textContent).toBe("Playback");

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render("/library");
    expect(required("select-library").textContent).toBe("Library");
    expect(navLabels()).toEqual(["Library", "Books", "Authors"]);
  });

  it("selects the landing view at the module root, and only it", async () => {
    await render("/signage");

    expect(current()).toEqual(["select-signage"]);
    expect(required("select-signage").getAttribute("aria-current")).toBe("page");
  });

  it("selects the declared page for its route and for a module-owned detail route beneath it", async () => {
    for (const [path, selected] of [
      ["/signage/timelines", "select-signage-timelines"],
      ["/signage/images", "select-signage-images"],
      ["/signage/displays/42", "select-signage-displays"],
      ["/signage/providers", "select-signage-providers"],
    ] as const) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render(path);
      expect(context(), path).toBe("module");
      expect(current(), path).toEqual([selected]);
    }
  });

  it("enters the module's navigation from a deep link", async () => {
    await render("/signage/timelines");

    expect(context()).toBe("module");
    expect(required("select-signage").getAttribute("aria-current")).toBeNull();
  });

  it("does not remount the running module when it moves between its own pages", async () => {
    const { history, mounted, unmounted } = await render("/signage");

    await click(required("select-signage-timelines"));
    await click(required("select-signage-images"));
    await click(required("select-signage"));

    expect(history.entries).toEqual([
      "/signage",
      "/signage/timelines",
      "/signage/images",
      "/signage",
    ]);
    expect(mounted).toEqual(["signage"]);
    expect(unmounted).toEqual([]);
  });
});

describe("entry icons (ADR 0069)", () => {
  const iconOf = (testId: string) =>
    required(testId).querySelector<SVGElement>("svg")?.dataset.icon ?? null;

  it("draws a declared icon beside the landing entry and each page in the expanded sidebar", async () => {
    await render("/signage");

    expect(
      [
        "select-signage",
        ...["timelines", "images", "displays", "providers"].map((id) => `select-signage-${id}`),
      ].map(iconOf),
    ).toEqual(["entry:play", "entry:calendar", "entry:image", "entry:monitor", "entry:plug"]);
  });

  it("keeps the icon decorative: the label is the accessible name, and the icon is hidden", async () => {
    await render("/signage");

    for (const [testId, label] of [
      ["select-signage", "Playback"],
      ["select-signage-images", "Images"],
    ] as const) {
      const link = required(testId);
      expect(link.textContent).toBe(label);
      const svg = link.querySelector("svg");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(svg?.getAttribute("focusable")).toBe("false");
      expect(link.hasAttribute("aria-label")).toBe(false);
    }
  });

  it("draws a text-only entry, with no placeholder, for a module that declares none", async () => {
    await render("/library");

    expect(
      [...required("module-subnavigation-library").querySelectorAll("a")].map((a) =>
        a.querySelector("svg"),
      ),
    ).toEqual([null, null, null]);
  });

  it("draws exactly the entries that declare one when a module mixes them", async () => {
    const mixed: FakeModule = {
      id: "mixed",
      name: "Mixed",
      landingIcon: "play",
      pages: [
        { id: "one", label: "One", path: "one" },
        { icon: "image", id: "two", label: "Two", path: "two" },
      ],
    };
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    const history = createMemoryHostHistory("/mixed");
    const platform = navigationPlatform({ groups: [], modules: [mixed] });
    await act(async () => {
      root.render(
        <HostApp
          config={{ apiBaseUrl, fetch: platform.fetch }}
          history={history}
          importModule={async () => ({
            default: {
              abi: MODULE_UI_ABI_VERSION,
              id: "mixed",
              mount: () => () => {},
              version: "0.1.0",
            },
          })}
          sidebarPreference={createMemorySidebarPreference(undefined)}
          viewport={createMemoryHostViewport(false)}
        />,
      );
    });
    await settle();

    expect(["select-mixed", "select-mixed-one", "select-mixed-two"].map(iconOf)).toEqual([
      "entry:play",
      null,
      "entry:image",
    ]);
  });

  it("marks the selected entry the same way with or without an icon", async () => {
    await render("/signage/images");
    expect(current()).toEqual(["select-signage-images"]);
    expect(required("select-signage-images").dataset.navLevel).toBe("child");

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render("/library/books");
    expect(current()).toEqual(["select-library-books"]);
  });

  it("draws nothing for a name this Dashboard cannot draw, rather than a stand-in", async () => {
    const odd: FakeModule = {
      id: "odd",
      name: "Odd",
      landingIcon: "not-yet-an-icon",
      pages: [{ icon: "also-unknown", id: "one", label: "One", path: "one" }],
    };
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    const platform = navigationPlatform({ groups: [], modules: [odd] });
    await act(async () => {
      root.render(
        <HostApp
          config={{ apiBaseUrl, fetch: platform.fetch }}
          history={createMemoryHostHistory("/odd")}
          importModule={async () => ({
            default: {
              abi: MODULE_UI_ABI_VERSION,
              id: "odd",
              mount: () => () => {},
              version: "0.1.0",
            },
          })}
          sidebarPreference={createMemorySidebarPreference(undefined)}
          viewport={createMemoryHostViewport(false)}
        />,
      );
    });
    await settle();

    expect(iconOf("select-odd")).toBeNull();
    expect(iconOf("select-odd-one")).toBeNull();
    expect(navLabels()).toEqual(["Odd", "One"]);
  });

  it("never invents a generic Home or Overview entry: the landing entry is the module's own label or name", async () => {
    for (const [path, landing] of [
      ["/signage", "Playback"],
      ["/library", "Library"],
    ] as const) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render(path);
      const labels = navLabels();
      expect(labels[0], path).toBe(landing);
      expect(labels, path).not.toContain("Home");
      expect(labels, path).not.toContain("Overview");
    }
  });

  it("draws the icons in the collapsed rail's menu, in order, and none for an older module", async () => {
    await render("/signage", { collapsed: true });
    await click(required("module-toggle-signage"));
    const items = [...required("module-flyout-signage").querySelectorAll('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      "Playback",
      "Timelines",
      "Images",
      "Displays",
      "Providers",
    ]);
    expect(items.map((item) => item.querySelector("svg")?.dataset.icon)).toEqual([
      "entry:play",
      "entry:calendar",
      "entry:image",
      "entry:monitor",
      "entry:plug",
    ]);
    expect(items[0]?.getAttribute("aria-current")).toBe("page");

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render("/library", { collapsed: true });
    await click(required("module-toggle-library"));
    expect(
      [...required("module-flyout-library").querySelectorAll('[role="menuitem"]')].map((item) =>
        item.querySelector("svg"),
      ),
    ).toEqual([null, null, null]);
  });

  it("keeps the rail menu's keyboard behaviour with icons: arrows move, Escape returns focus", async () => {
    await render("/signage", { collapsed: true });
    await key(required("module-toggle-signage"), "ArrowDown");
    const items = [
      ...required("module-flyout-signage").querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
    expect(document.activeElement).toBe(items[0]);
    await key(items[0] as Element, "ArrowDown");
    expect(document.activeElement).toBe(items[1]);
    await key(items[1] as Element, "End");
    expect(document.activeElement).toBe(items.at(-1));
    await key(items.at(-1) as Element, "Escape");
    expect(document.activeElement).toBe(required("module-toggle-signage"));
  });

  it("draws the icons in the phone drawer at the large touch height", async () => {
    await render("/signage/images", { compact: true });
    await click(required("mobile-navigation-trigger"));

    const drawer = required("navigation-drawer");
    const links = [
      ...drawer.querySelectorAll<HTMLElement>('[data-testid="module-subnavigation-signage"] a'),
    ];
    expect(links.map((link) => link.querySelector("svg")?.dataset.icon)).toEqual([
      "entry:play",
      "entry:calendar",
      "entry:image",
      "entry:monitor",
      "entry:plug",
    ]);
    for (const link of links) {
      expect(link.style.minHeight).toBe("var(--ekklesia-control-height-lg)");
    }
    expect(drawer.querySelector('[aria-current="page"]')?.textContent).toBe("Images");
  });

  it("leaves the module's own icon, the header, and Settings as they were", async () => {
    await render("/signage");

    expect(required("module-navigation-title").querySelector("svg")).toBeNull();
    expect(required("select-module-settings-signage").querySelector("svg")?.dataset.icon).toBe(
      "settings",
    );
    await click(required("navigation-all-modules"));
    // The module's own icon (not its landing icon) is the one drawn in the global list.
    expect(required("select-signage").querySelector("svg")?.dataset.icon).toBe(
      "module:monitor-play",
    );
  });

  it("draws no entry icons for a module that declares no pages: it is one global item", async () => {
    await render("/bible");

    expect(context()).toBe("global");
    expect(container.querySelector('svg[data-icon^="entry:"]')).toBeNull();
  });
});

describe("the module's header", () => {
  it("is plain text: not a link, not a button, not focusable, and never current", async () => {
    for (const path of ["/signage", "/signage/timelines", "/settings/signage?return=%2Fsignage"]) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render(path);

      const header = required("module-navigation-header");
      const title = required("module-navigation-title");
      expect(title.textContent, path).toBe("Signage");
      expect(title.tagName, path).toBe("SPAN");
      expect(title.closest("a"), path).toBeNull();
      expect(title.querySelector("a, button, [tabindex]"), path).toBeNull();
      expect(title.hasAttribute("tabindex"), path).toBe(false);
      expect(title.hasAttribute("aria-current"), path).toBe(false);
      expect(title.hasAttribute("data-nav-ancestor"), path).toBe(false);
      expect(header.querySelector("[aria-current], [data-nav-ancestor], a"), path).toBeNull();
      // The only interactive thing in the header is the back arrow.
      expect([...header.querySelectorAll("button")].map((b) => b.dataset.testid)).toEqual([
        "navigation-all-modules",
      ]);
    }
  });

  it("does nothing when clicked: no navigation, no new entry", async () => {
    const { history } = await render("/signage/timelines");

    await click(required("module-navigation-title"));
    await click(required("module-navigation-title").querySelector("span") as Element);

    expect(history.entries).toEqual(["/signage/timelines"]);
    expect(history.pathname()).toBe("/signage/timelines");
    expect(context()).toBe("module");
  });

  it("is drawn with no selected-item look of its own in the stylesheet", () => {
    const rule = /\.ek-shell-nav-title \{([^}]*)\}/u.exec(SHELL_STYLESHEET)?.[1] ?? "";
    expect(rule).toContain("cursor: default");
    expect(rule).not.toContain("background");
    expect(SHELL_STYLESHEET).not.toContain('.ek-shell-nav-title[aria-current="page"]');
  });

  it("is not part of the tab order: the first tab stop is the back arrow, then the landing view", async () => {
    await render("/signage");

    const stops = [...required("host-sidebar").querySelectorAll<HTMLElement>("nav a, nav button")]
      .filter((element) => element.tabIndex >= 0)
      .map((element) => element.dataset.testid);
    expect(stops.slice(0, 3)).toEqual([
      "navigation-all-modules",
      "select-signage",
      "select-signage-timelines",
    ]);
  });
});

describe("a module that declares no pages", () => {
  it("is opened with one click and keeps the global navigation, selected where it sits", async () => {
    const { history, mounted } = await render("/");

    await click(required("select-bible"));

    expect(history.pathname()).toBe("/bible");
    expect(history.entries).toEqual(["/", "/bible"]);
    expect(context()).toBe("global");
    expect(query("navigation-all-modules")).toBeNull();
    expect(query("module-navigation-header")).toBeNull();
    expect(query("module-subnavigation-bible")).toBeNull();
    expect(current()).toEqual(["select-bible"]);
    expect(required("group-members-presentation").contains(required("select-bible"))).toBe(true);
    expect(isolatedText(query("module-container"))).toBe("bible mounted");
    expect(mounted).toEqual(["bible"]);
  });

  it("keeps the administrator's groups and every other module in view", async () => {
    await render("/bible");

    const top = [...required("module-navigation").children].map((item) =>
      item.getAttribute("data-testid"),
    );
    expect(top.slice(0, 2)).toEqual(["group-presentation", "group-people-ministry"]);
    expect(required("group-members-presentation").contains(required("select-bible"))).toBe(true);
    expect(query("select-overview")).not.toBeNull();
    expect(query("select-settings")).not.toBeNull();
    expect(query("select-library")).not.toBeNull();
    expect(query("select-signage")).not.toBeNull();
  });

  it("refreshes, and walks Back and Forward, in the global navigation", async () => {
    const { history } = await render("/bible");
    expect(context()).toBe("global");
    expect(current()).toEqual(["select-bible"]);

    await click(required("select-overview"));
    expect(context()).toBe("global");
    await act(async () => {
      history.go(-1);
    });
    expect(history.pathname()).toBe("/bible");
    expect(context()).toBe("global");
    expect(current()).toEqual(["select-bible"]);
    await act(async () => {
      history.go(1);
    });
    expect(history.pathname()).toBe("/");
    expect(context()).toBe("global");
  });

  it("does not move focus into the sidebar's other lists when it is chosen", async () => {
    await render("/");
    const bible = required("select-bible");
    bible.focus();

    await click(bible);

    expect(context()).toBe("global");
    expect(query("navigation-context-announcement")?.textContent).toBe("");
  });

  it("does not remount when the person goes from it to another single-page module", async () => {
    const { mounted, unmounted } = await render("/bible");

    await click(required("select-announcements"));

    expect(context()).toBe("global");
    expect(mounted).toEqual(["bible", "announcements"]);
    expect(unmounted).toEqual(["bible"]);
  });

  it("is a plain link in the collapsed rail, in its group's menu, with no module menu or back arrow", async () => {
    await render("/bible", { collapsed: true });

    expect(context()).toBe("global");
    expect(query("navigation-all-modules")).toBeNull();
    expect(query("module-toggle-bible")).toBeNull();
    expect(required("group-toggle-presentation").dataset.navGroupState).toBe("contains-current");
    await click(required("group-toggle-presentation"));
    expect(required("group-flyout-presentation-bible").getAttribute("aria-current")).toBe("page");
  });

  it("is a plain link in the phone drawer, with no back arrow, closing once chosen", async () => {
    const { history } = await render("/", { compact: true });
    await click(required("mobile-navigation-trigger"));
    expect(query("navigation-all-modules")).toBeNull();

    await click(required("select-bible"));

    expect(history.pathname()).toBe("/bible");
    expect(query("navigation-drawer")).toBeNull();
    await click(required("mobile-navigation-trigger"));
    expect(query("navigation-all-modules")).toBeNull();
    expect(required("select-bible").getAttribute("aria-current")).toBe("page");
  });

  it("has no module navigation for its Settings either: they stay in global Settings", async () => {
    const { history } = await render("/announcements");
    expect(context()).toBe("global");
    // Its Settings are not offered beside the module...
    expect(query("select-module-settings-announcements")).toBeNull();

    // ...they are reached through global Settings, where the module is listed.
    await click(required("select-settings"));
    expect(history.pathname()).toBe("/settings");
    await click(required("select-module-settings-announcements"));
    expect(history.pathname()).toBe("/settings/announcements");
    expect(context()).toBe("global");
    expect(current()).toEqual(["select-module-settings-announcements"]);
  });

  it("keeps the global navigation, and the page's Back link, on its Settings page even with a return target", async () => {
    await render("/settings/announcements?return=%2Fannouncements");

    expect(context()).toBe("global");
    expect(query("navigation-all-modules")).toBeNull();
    expect(current()).toEqual(["select-module-settings-announcements"]);
    const back = required("module-settings").querySelector(".ek-page-header__back");
    expect(back?.getAttribute("href")).toBe("/announcements");
  });
});

describe("the back arrow", () => {
  it("is a button that offers no address, named for what it shows", async () => {
    await render("/signage");

    const back = required("navigation-all-modules");
    expect(back.tagName).toBe("BUTTON");
    expect(back.hasAttribute("href")).toBe(false);
    // An arrow, not a word: its tooltip is "Back" and its accessible name "Back to modules".
    expect(back.textContent).toBe("");
    expect(back.getAttribute("aria-label")).toBe("Back to modules");
    expect(required("host-sidebar").textContent).not.toContain("All modules");
    expect(back.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(back.closest("nav")?.getAttribute("aria-label")).toBe("Dashboard");
  });

  it("restores the administrator's groups at the same address, without a new entry", async () => {
    const { history, platform, mounted, unmounted } = await render("/signage/timelines");
    const calls = platform.calls.length;

    await click(required("navigation-all-modules"));

    expect(context()).toBe("global");
    expect(history.entries).toEqual(["/signage/timelines"]);
    const top = [...required("module-navigation").children].map((item) =>
      item.getAttribute("data-testid"),
    );
    expect(top.slice(0, 2)).toEqual(["group-presentation", "group-people-ministry"]);
    expect(
      [...required("group-members-presentation").querySelectorAll("a")].map((a) => a.textContent),
    ).toEqual(["Signage", "Announcements", "Bible"]);
    expect(
      [...required("group-members-people-ministry").querySelectorAll("a")].map(
        (a) => a.textContent,
      ),
    ).toEqual(["People", "Scheduling"]);
    // The module stays open and mounted, is the one current place, and its pages are not listed.
    expect(current()).toEqual(["select-signage"]);
    expect(required("select-signage").textContent).toBe("Signage");
    expect(query("module-subnavigation-signage")).toBeNull();
    expect(mounted).toEqual(["signage"]);
    expect(unmounted).toEqual([]);
    // It is presentation only: nothing is written and nothing is fetched again.
    expect(platform.writes()).toEqual([]);
    expect(platform.calls.length).toBe(calls);
  });

  it("returns to the module's navigation when the same module is chosen again, adding no entry", async () => {
    const { history } = await render("/signage/timelines");
    await click(required("navigation-all-modules"));

    await click(required("select-signage"));

    expect(context()).toBe("module");
    expect(history.pathname()).toBe("/signage");
    await click(required("navigation-all-modules"));
    // Choosing it from the global list opened its landing view, as it always has.
    expect(history.entries).toEqual(["/signage/timelines", "/signage"]);
  });

  it("opens another module's navigation when a different module with pages is chosen", async () => {
    const { history, mounted, unmounted } = await render("/signage");
    await click(required("navigation-all-modules"));

    await click(required("select-library"));

    expect(history.pathname()).toBe("/library");
    expect(context()).toBe("module");
    expect(navLabels()).toEqual(["Library", "Books", "Authors"]);
    expect(mounted).toEqual(["signage", "library"]);
    expect(unmounted).toEqual(["signage"]);
  });

  it("opens a single-page module in the global navigation when that is chosen", async () => {
    const { history } = await render("/signage");
    await click(required("navigation-all-modules"));

    await click(required("select-bible"));

    expect(history.pathname()).toBe("/bible");
    expect(context()).toBe("global");
    expect(current()).toEqual(["select-bible"]);
  });

  it("leads to the Overview, which is global", async () => {
    const { history } = await render("/signage");
    await click(required("navigation-all-modules"));

    await click(required("select-overview"));

    expect(history.pathname()).toBe("/");
    expect(context()).toBe("global");
  });

  it("holds only while that page is open: Back to it enters the module's navigation again", async () => {
    const { history } = await render("/");
    await click(required("select-signage"));
    await click(required("select-signage-images"));
    await click(required("navigation-all-modules"));
    await click(required("select-overview"));

    await act(async () => {
      history.go(-1);
    });
    expect(history.pathname()).toBe("/signage/images");
    expect(context()).toBe("module");
  });

  it("announces the change politely and puts focus back where the person was", async () => {
    await render("/signage/timelines");
    required("navigation-all-modules").focus();

    await click(required("navigation-all-modules"));

    const status = required("navigation-context-announcement");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("Showing all modules");
    expect(document.activeElement).toBe(required("select-signage"));

    await click(required("select-signage"));
    // The landing view is an entry of its own, so it counts beside the four declared pages.
    expect(status.textContent).toBe("Showing Signage navigation, 5 pages");
  });
});

describe("Back, Forward, refresh, and Settings", () => {
  it("walks Back and Forward through module pages with the navigation following", async () => {
    const { history } = await render("/signage");
    await click(required("select-signage-timelines"));
    await click(required("select-signage-displays"));

    await act(async () => {
      history.go(-1);
    });
    expect(current()).toEqual(["select-signage-timelines"]);
    await act(async () => {
      history.go(-1);
    });
    expect(current()).toEqual(["select-signage"]);
    await act(async () => {
      history.go(1);
    });
    expect(current()).toEqual(["select-signage-timelines"]);
    expect(context()).toBe("module");
  });

  it("opens the module's own Settings from its navigation, keeping the module's navigation", async () => {
    const { history } = await render("/signage/images");

    const settings = required("select-module-settings-signage");
    expect(settings.getAttribute("href")).toBe("/settings/signage?return=%2Fsignage%2Fimages");
    await click(settings);

    expect(history.pathname()).toBe("/settings/signage");
    expect(history.search()).toBe("?return=%2Fsignage%2Fimages");
    expect(context()).toBe("module");
    // The same header and entries, with Signage's Settings the one selected item.
    expect(current()).toEqual(["select-module-settings-signage"]);
    expect(
      [...required("module-subnavigation-signage").querySelectorAll("a")].map((a) => a.textContent),
    ).toEqual(["Playback", "Timelines", "Images", "Displays", "Providers"]);
    expect(required("module-navigation-title").hasAttribute("aria-current")).toBe(false);
    // No unrelated module and no global Settings hierarchy.
    expect(query("select-bible")).toBeNull();
    expect(query("select-settings")).toBeNull();
    expect(query("settings-subnavigation")).toBeNull();
    expect(query("module-settings")).not.toBeNull();
  });

  it("puts module Settings below the separator, after every entry", async () => {
    await render("/signage");

    const nav = required("module-focused-navigation");
    const divider = nav.querySelector(".ek-shell-nav__divider") as Element;
    const lists = nav.querySelector('[data-testid="module-subnavigation-signage"]') as Element;
    expect(lists.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      divider.compareDocumentPosition(required("select-module-settings-signage")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("returns to the originating page, and Back and Forward keep the right context", async () => {
    const { history } = await render("/signage/images");
    await click(required("select-module-settings-signage"));

    await act(async () => {
      history.go(-1);
    });
    expect(history.pathname()).toBe("/signage/images");
    expect(context()).toBe("module");
    expect(current()).toEqual(["select-signage-images"]);
    await act(async () => {
      history.go(1);
    });
    expect(history.pathname()).toBe("/settings/signage");
    expect(context()).toBe("module");
    // Beside the module's own navigation the page has no Back link of its own: the landing entry is
    // the way back. Choosing it returns to the landing view, still in the module.
    expect(required("module-settings").querySelector(".ek-page-header__back")).toBeNull();
    await click(required("select-signage"));
    expect(history.pathname()).toBe("/signage");
    expect(context()).toBe("module");
    expect(current()).toEqual(["select-signage"]);
  });

  it("opens module Settings from the landing view carrying the landing view", async () => {
    await render("/signage");

    expect(required("select-module-settings-signage").getAttribute("href")).toBe(
      "/settings/signage?return=%2Fsignage",
    );
  });

  it("keeps the module's navigation on a refresh of its Settings page", async () => {
    await render("/settings/signage?return=%2Fsignage%2Fdisplays");

    expect(context()).toBe("module");
    expect(current()).toEqual(["select-module-settings-signage"]);
    expect(required("select-module-settings-signage").getAttribute("href")).toBe(
      "/settings/signage?return=%2Fsignage%2Fdisplays",
    );
  });

  it("keeps the page's Back link when module Settings is reached through global Settings", async () => {
    await render("/settings/signage");

    expect(context()).toBe("global");
    const back = required("module-settings").querySelector(".ek-page-header__back");
    expect(back?.getAttribute("href")).toBe("/settings");
  });

  it("brings the Back link back once the back arrow shows the global navigation", async () => {
    await render("/settings/signage?return=%2Fsignage%2Fimages");
    expect(required("module-settings").querySelector(".ek-page-header__back")).toBeNull();

    await click(required("navigation-all-modules"));

    const back = required("module-settings").querySelector(".ek-page-header__back");
    expect(back?.getAttribute("href")).toBe("/signage/images");
  });

  it("offers no Settings link to a module with pages but nothing to configure", async () => {
    await render("/library");

    expect(context()).toBe("module");
    expect(query("select-module-settings-library")).toBeNull();
    expect(query("select-settings")).toBeNull();
  });

  it("keeps the global navigation for Settings opened any other way", async () => {
    for (const path of [
      "/settings/signage",
      "/settings/signage?return=%2Fbible",
      "/settings/signage?return=https://evil.example.test/",
      "/settings/signage?return=%2Fsignage%2Fnope",
    ]) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render(path);
      expect(context(), path).toBe("global");
      expect(query("navigation-all-modules"), path).toBeNull();
    }
  });

  it("reaches global Settings through the global navigation, independently", async () => {
    const { history } = await render("/signage");
    await click(required("navigation-all-modules"));

    await click(required("select-settings"));

    expect(history.pathname()).toBe("/settings");
    expect(context()).toBe("global");
    expect(query("settings-subnavigation")).not.toBeNull();
    expect(query("host-account-menu")).not.toBeNull();
  });

  it("goes back to the groups from module Settings without leaving the page", async () => {
    const { history } = await render("/settings/signage?return=%2Fsignage%2Fimages");

    await click(required("navigation-all-modules"));

    expect(context()).toBe("global");
    expect(history.pathname()).toBe("/settings/signage");
    // Global Settings, with this module's Settings page the selected item in it.
    expect(query("select-settings")).not.toBeNull();
    expect(current()).toEqual(["select-module-settings-signage"]);
  });
});

describe("grouped and ungrouped modules", () => {
  it("treats a module in no group exactly like a grouped one", async () => {
    const { history } = await render("/");
    expect(required("module-navigation").contains(required("select-library"))).toBe(true);
    expect(required("group-members-presentation").contains(required("select-library"))).toBe(false);

    await click(required("select-library"));

    expect(history.pathname()).toBe("/library");
    expect(context()).toBe("module");
    await click(required("navigation-all-modules"));
    expect(current()).toEqual(["select-library"]);
    // Ungrouped, so its landing link is a top-level item and no group opens for it.
    expect(required("select-library").closest('[data-testid^="group-"]')).toBeNull();
  });

  it("never puts a group in an address", async () => {
    const { history } = await render("/");
    await click(required("select-signage"));
    expect(history.pathname()).toBe("/signage");
    await click(required("select-signage-providers"));
    expect(history.pathname()).toBe("/signage/providers");
  });
});

describe("modules that cannot be opened", () => {
  it("keeps the global navigation on a turned-off module, which says it is unavailable", async () => {
    await render("/archive");

    expect(query("host-module-unavailable")).not.toBeNull();
    expect(context()).toBe("global");
    expect(query("navigation-all-modules")).toBeNull();
  });

  it("keeps the global navigation on a module this person is not offered, mounting nothing", async () => {
    const { mounted } = await render("/finance");

    expect(query("host-module-unavailable")).not.toBeNull();
    expect(context()).toBe("global");
    expect(mounted).toEqual([]);
  });

  it("keeps the global navigation on a path no declared page owns, mounting nothing", async () => {
    const { mounted } = await render("/signage/nope");

    expect(query("host-not-found")).not.toBeNull();
    expect(context()).toBe("global");
    expect(mounted).toEqual([]);
  });

  it("does not invent a /<module-id>/playback route for the landing view's label", async () => {
    const { mounted } = await render("/signage/playback");

    expect(query("host-not-found")).not.toBeNull();
    expect(context()).toBe("global");
    expect(mounted).toEqual([]);
  });

  it("is global on every platform page", async () => {
    for (const path of ["/", "/settings", "/settings/navigation", "/account", "/missing"]) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render(path);
      expect(context(), path).toBe("global");
    }
  });
});

describe("the collapsed rail", () => {
  it("shows the back arrow and the module as icons, named by their tooltips", async () => {
    await render("/signage/images", { collapsed: true });

    const back = required("navigation-all-modules");
    expect(back.getAttribute("aria-label")).toBe("Back to modules");
    await act(async () => {
      back.focus();
    });
    expect(required("nav-tooltip").textContent).toBe("Back");
    expect(required("module-toggle-signage").getAttribute("aria-haspopup")).toBe("menu");
    expect(required("module-toggle-signage").dataset.navGroupState).toBe("contains-current");
    expect(query("group-toggle-presentation")).toBeNull();
  });

  it("opens a menu of the landing view first, then the pages, and stays collapsed", async () => {
    const { history, mounted } = await render("/signage", { collapsed: true });
    await click(required("module-toggle-signage"));

    const menu = required("module-flyout-signage");
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      "Playback",
      "Timelines",
      "Images",
      "Displays",
      "Providers",
    ]);
    expect(items.map((item) => item.getAttribute("href"))).toEqual([
      "/signage",
      "/signage/timelines",
      "/signage/images",
      "/signage/displays",
      "/signage/providers",
    ]);
    expect(items[0]?.getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(items[0]);

    await click(required("select-signage-images"));

    expect(history.pathname()).toBe("/signage/images");
    expect(query("module-flyout-signage")).toBeNull();
    expect(required("host-sidebar").dataset.sidebar).toBe("collapsed");
    expect(mounted).toEqual(["signage"]);
  });

  it("selects the page, not the landing view, while a declared page is open", async () => {
    await render("/signage/images", { collapsed: true });
    await click(required("module-toggle-signage"));

    const items = [...required("module-flyout-signage").querySelectorAll('[role="menuitem"]')];
    expect(
      items.filter((item) => item.hasAttribute("aria-current")).map((i) => i.textContent),
    ).toEqual(["Images"]);
  });

  it("labels the landing view with the module's name in the rail menu when the module gives no label", async () => {
    await render("/library", { collapsed: true });
    await click(required("module-toggle-library"));

    expect(
      [...required("module-flyout-library").querySelectorAll('[role="menuitem"]')].map(
        (item) => item.textContent,
      ),
    ).toEqual(["Library", "Books", "Authors"]);
  });

  it("closes the menu with Escape and returns focus to the module", async () => {
    await render("/signage", { collapsed: true });
    await key(required("module-toggle-signage"), "ArrowDown");

    const first = required("module-flyout-signage").querySelector('[role="menuitem"]') as Element;
    await key(first, "Escape");

    expect(query("module-flyout-signage")).toBeNull();
    expect(document.activeElement).toBe(required("module-toggle-signage"));
  });

  it("shows the module's own Settings as a gear icon, current on its Settings page", async () => {
    await render("/settings/signage?return=%2Fsignage", { collapsed: true });

    const settings = required("select-module-settings-signage");
    expect(settings.getAttribute("aria-current")).toBe("page");
    expect(settings.querySelector("[data-nav-label]")?.textContent).toBe("Settings");
    expect(settings.querySelector("svg")?.dataset.icon).toBe("settings");
    expect(query("select-settings")).toBeNull();
  });

  it("returns to the groups' icons, focusing the group that holds the module", async () => {
    await render("/signage", { collapsed: true });

    await click(required("navigation-all-modules"));

    expect(required("group-toggle-presentation").dataset.navGroupState).toBe("contains-current");
    expect(document.activeElement).toBe(required("group-toggle-presentation"));
    expect(required("host-sidebar").dataset.sidebar).toBe("collapsed");
  });
});

describe("the phone drawer", () => {
  it("shows the module's own navigation, and closes once a page is chosen", async () => {
    const { history } = await render("/signage", { compact: true });
    expect(query("mobile-header")).not.toBeNull();

    await click(required("mobile-navigation-trigger"));
    const drawer = required("navigation-drawer");

    expect(drawer.getAttribute("role")).toBe("dialog");
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    expect(drawer.contains(required("navigation-all-modules"))).toBe(true);
    expect(required("module-navigation-title").textContent).toBe("Signage");
    expect(
      [...required("module-subnavigation-signage").querySelectorAll("a")].map((a) => a.textContent),
    ).toEqual(["Playback", "Timelines", "Images", "Displays", "Providers"]);
    for (const link of drawer.querySelectorAll("nav a, nav button")) {
      expect((link as HTMLElement).style.minHeight, link.textContent ?? "").toBe(
        "var(--ekklesia-control-height-lg)",
      );
    }

    await click(required("select-signage-displays"));

    expect(history.pathname()).toBe("/signage/displays");
    expect(query("navigation-drawer")).toBeNull();
    expect(document.activeElement).toBe(required("host-main-region"));
  });

  it("closes the drawer when the landing entry is chosen, and selects it", async () => {
    const { history } = await render("/signage/images", { compact: true });
    await click(required("mobile-navigation-trigger"));

    await click(required("select-signage"));

    expect(history.pathname()).toBe("/signage");
    expect(query("navigation-drawer")).toBeNull();
    await click(required("mobile-navigation-trigger"));
    expect(required("select-signage").getAttribute("aria-current")).toBe("page");
  });

  it("keeps the drawer, its focus trap, and its scroll lock while the back arrow is chosen", async () => {
    const { history } = await render("/signage/images", { compact: true });
    await click(required("mobile-navigation-trigger"));
    expect(document.documentElement.style.overflow).toBe("hidden");

    await click(required("navigation-all-modules"));

    expect(query("navigation-drawer")).not.toBeNull();
    expect(history.entries).toEqual(["/signage/images"]);
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(required("host-main-region").hasAttribute("inert")).toBe(true);
    expect(required("group-toggle-presentation").style.minHeight).toBe(
      "var(--ekklesia-control-height-lg)",
    );
    expect(document.activeElement).toBe(required("select-signage"));
  });

  it("closes the drawer when a module is chosen from the back arrow's list", async () => {
    const { history } = await render("/signage", { compact: true });
    await click(required("mobile-navigation-trigger"));
    await click(required("navigation-all-modules"));

    await click(required("select-bible"));

    expect(history.pathname()).toBe("/bible");
    expect(query("navigation-drawer")).toBeNull();
  });

  it("follows a layout change between phone and desktop without remounting the module", async () => {
    const { viewport, mounted, unmounted } = await render("/signage/images", {
      compact: true,
    });
    await click(required("mobile-navigation-trigger"));
    await click(required("navigation-all-modules"));

    await act(async () => {
      viewport.setCompact(false);
    });

    expect(query("navigation-drawer")).toBeNull();
    // The choice belongs to the open page, not to the layout: the sidebar shows what the drawer did.
    expect(context()).toBe("global");
    expect(mounted).toEqual(["signage"]);
    expect(unmounted).toEqual([]);
  });

  it("keeps the sidebar, and the collapsed rail's flyouts inside it, above page content (ADR 0072)", () => {
    // The sidebar is sticky, so it is a stacking context: without its own layer, a flyout's z-index
    // counted only inside it and any positioned element of a module's page (Signage's live
    // preview) painted over the flyout.
    const rule = (selector: string): string => {
      const start = SHELL_STYLESHEET.indexOf(`\n${selector} {`);
      expect(start).toBeGreaterThanOrEqual(0);
      return SHELL_STYLESHEET.slice(start, SHELL_STYLESHEET.indexOf("\n}", start + 1));
    };
    expect(rule(".ek-shell-sidebar")).toMatch(/position: sticky;/u);
    expect(rule(".ek-shell-sidebar")).toContain("z-index: var(--ekklesia-layer-navigation)");
    expect(rule(".ek-shell-mobile-bar")).toContain("z-index: var(--ekklesia-layer-navigation)");
    expect(rule(".ek-shell-drawer-backdrop")).toContain("z-index: var(--ekklesia-layer-modal)");
    expect(rule(".ek-shell-drawer")).toContain("z-index: calc(var(--ekklesia-layer-modal) + 1)");
  });
});
