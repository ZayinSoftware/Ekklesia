import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory, type MemoryHostHistory } from "../src/browser/host-history.js";
import { createMemoryHostViewport } from "../src/browser/host-viewport.js";
import { createMemoryNavigationExpansion } from "../src/browser/navigation-expansion.js";
import {
  describeModulePlace,
  locateModule,
  moveGroup,
  moveModule,
} from "../src/browser/navigation-arrangement.js";
import { createMemorySidebarPreference } from "../src/browser/sidebar-preference.js";
import type { NavigationLayout } from "../src/host-protocol.js";
import {
  CHURCH_GROUPS,
  CHURCH_MODULES,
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
 * Settings → Navigation (ADR 0067): creating, renaming, and deleting groups; moving and reordering
 * modules by the Move menu (keyboard and screen reader), and by dragging with a mouse or a finger;
 * saving each finished move once; and the sidebar following at once.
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

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

interface Rendered {
  readonly history: MemoryHostHistory;
  readonly platform: NavigationPlatform;
}

async function render(
  options: {
    readonly path?: string;
    readonly modules?: readonly FakeModule[];
    readonly groups?: readonly FakeGroup[];
    readonly sections?: readonly string[];
    readonly compact?: boolean;
  } = {},
): Promise<Rendered> {
  const history = createMemoryHostHistory(options.path ?? "/settings/navigation");
  const platform = navigationPlatform({
    groups: options.groups ?? CHURCH_GROUPS,
    modules: options.modules ?? CHURCH_MODULES,
    ...(options.sections ? { sections: options.sections } : {}),
  });
  await act(async () => {
    root.render(
      <HostApp
        config={{ apiBaseUrl, fetch: platform.fetch }}
        history={history}
        navigationExpansion={createMemoryNavigationExpansion()}
        sidebarPreference={createMemorySidebarPreference()}
        viewport={createMemoryHostViewport(options.compact ?? false)}
      />,
    );
  });
  await settle();
  return { history, platform };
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
  await settle();
}

async function key(element: Element, name: string): Promise<void> {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name }),
    );
  });
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.closest("form")?.requestSubmit();
  });
  await settle();
}

/** Opens a Move menu and chooses one of its items, as a keyboard user would. */
async function chooseFromMenu(trigger: HTMLElement, itemTestId: string): Promise<void> {
  await key(trigger, "ArrowDown");
  await click(required(itemTestId));
}

function names(listTestId: string): string[] {
  return [...required(listTestId).querySelectorAll(".ek-shell-arrange__name")].map(
    (element) => element.textContent ?? "",
  );
}

function sidebarGroupMembers(groupId: string): string[] {
  return [
    ...(required("host-sidebar")
      .querySelector(`[data-testid="group-members-${groupId}"]`)
      ?.querySelectorAll("a") ?? []),
  ].map((link) => link.textContent ?? "");
}

function layoutSaves(platform: NavigationPlatform) {
  return platform
    .writes()
    .filter((call) => call.method === "PUT" && call.path.endsWith("/navigation/layout"));
}

describe("Settings → Navigation is a real Settings page", () => {
  it("is listed under Platform in Settings for whoever may organize the navigation", async () => {
    await render();

    expect(required("select-settings-navigation").getAttribute("href")).toBe(
      "/settings/navigation",
    );
    expect(required("select-settings-navigation").getAttribute("aria-current")).toBe("page");
    expect(required("settings-navigation-page").querySelector("h1")?.textContent).toBe(
      "Navigation",
    );
  });

  it("shows each group with its modules, their own pages beside them, and Ungrouped last", async () => {
    await render();

    expect(names("arrange-list-group:presentation")).toEqual([
      "Signage",
      "Announcements",
      "Bible",
      "Games",
    ]);
    expect(names("arrange-list-group:people-ministry")).toEqual([
      "People",
      "Scheduling",
      "Check-In",
    ]);
    expect(names("arrange-list-ungrouped")).toEqual(["Media"]);
    // A module's pages travel with it: they are listed under it, and are nothing to drag on their own.
    expect(required("arrange-pages-signage").textContent).toContain(
      "Channels · Timelines · Playback",
    );
    expect(query("drag-channels")).toBeNull();
    expect(query("arrange-module-channels")).toBeNull();
  });

  it("is not available to someone who may not organize the navigation", async () => {
    await render({ sections: ["displays"] });

    expect(query("settings-navigation-page")).toBeNull();
    expect(query("settings-no-access")).not.toBeNull();
    expect(query("select-settings-navigation")).toBeNull();
  });

  it("explains grouping when there are no groups yet, with every module in Ungrouped", async () => {
    await render({ groups: [] });

    expect(required("navigation-arrangement").textContent).toContain("Create a group");
    expect(names("arrange-list-ungrouped")).toEqual(CHURCH_MODULES.map((module) => module.name));
  });

  it("has something useful to say when no module has a Dashboard page", async () => {
    await render({ groups: [], modules: [] });

    expect(required("navigation-arrangement").textContent).toContain("No modules to organize");
    expect(query("group-new")).not.toBeNull();
  });

  it("shows a turned-off module where it is kept, and says so", async () => {
    await render({
      modules: CHURCH_MODULES.map((module) =>
        module.id === "bible" ? { ...module, state: "disabled" } : module,
      ),
    });

    expect(required("arrange-module-bible").textContent).toContain("Turned off");
    // The sidebar does not show it.
    expect(sidebarGroupMembers("presentation")).toEqual(["Signage", "Announcements", "Games"]);
  });
});

describe("moving modules with the Move menu — the keyboard and screen-reader path", () => {
  it("moves a module down within its group, saves once, and announces where it went", async () => {
    const { platform } = await render();
    const trigger = required("move-signage");

    await chooseFromMenu(trigger, "move-signage-down");

    expect(names("arrange-list-group:presentation")).toEqual([
      "Announcements",
      "Signage",
      "Bible",
      "Games",
    ]);
    expect(layoutSaves(platform)).toHaveLength(1);
    expect(layoutSaves(platform)[0]?.body).toEqual({
      groups: [
        { id: "presentation", modules: ["announcements", "signage", "bible", "games"] },
        { id: "people-ministry", modules: ["people", "scheduling", "check-in"] },
      ],
      ungrouped: ["media"],
    });
    expect(required("navigation-announcement").textContent).toBe(
      "Signage is in Presentation, 2 of 4.",
    );
    // Focus stays on the thing being moved, so it can be moved again.
    expect(document.activeElement).toBe(required("move-signage"));
  });

  it("offers Move up and Move down only where they can go", async () => {
    await render();

    await key(required("move-signage"), "ArrowDown");
    expect(required("move-signage-up").getAttribute("aria-disabled")).toBe("true");
    expect(required("move-signage-down").getAttribute("aria-disabled")).toBeNull();
    await key(required("move-signage-up"), "Escape");
    expect(document.activeElement).toBe(required("move-signage"));
  });

  it("moves a module into another group, and back to Ungrouped", async () => {
    const { platform } = await render();

    await chooseFromMenu(required("move-media"), "move-media-to-presentation");
    expect(names("arrange-list-group:presentation").at(-1)).toBe("Media");
    expect(names("arrange-list-ungrouped")).toEqual([]);
    expect(required("arrange-ungrouped").textContent).toContain("Every module is in a group.");

    await chooseFromMenu(required("move-media"), "move-media-to-ungrouped");
    expect(names("arrange-list-ungrouped")).toEqual(["Media"]);
    expect(layoutSaves(platform)).toHaveLength(2);
  });

  it("reorders the modules in Ungrouped", async () => {
    await render({ groups: [] });

    await chooseFromMenu(required("move-bible"), "move-bible-up");

    expect(names("arrange-list-ungrouped").slice(0, 3)).toEqual([
      "Signage",
      "Bible",
      "Announcements",
    ]);
  });

  it("moves the whole module, its pages with it, and the sidebar follows at once", async () => {
    await render({ path: "/settings/navigation" });

    await chooseFromMenu(required("move-signage"), "move-signage-to-people-ministry");

    expect(names("arrange-list-group:people-ministry")).toEqual([
      "People",
      "Scheduling",
      "Check-In",
      "Signage",
    ]);
    expect(sidebarGroupMembers("people-ministry")).toEqual([
      "People",
      "Scheduling",
      "Check-In",
      "Signage",
    ]);
    expect(sidebarGroupMembers("presentation")).toEqual(["Announcements", "Bible", "Games"]);
    // Its address is its own, wherever it is.
    expect(required("select-signage").getAttribute("href")).toBe("/signage");
  });

  it("reorders groups", async () => {
    const { platform } = await render();

    await chooseFromMenu(required("group-people-ministry-actions"), "group-people-ministry-up");

    expect(
      [...container.querySelectorAll('[data-testid^="arrange-group-"]')].map(
        (element) => (element as HTMLElement).dataset.testid,
      ),
    ).toEqual(["arrange-group-people-ministry", "arrange-group-presentation"]);
    expect(
      (layoutSaves(platform)[0]?.body as { groups: { id: string }[] } | undefined)?.groups.map(
        (g) => g.id,
      ),
    ).toEqual(["people-ministry", "presentation"]);
    expect(required("navigation-announcement").textContent).toBe(
      "People & Ministry is group 1 of 2.",
    );
  });

  it("puts a move back, and says so, when it cannot be saved", async () => {
    const { platform } = await render();
    platform.failNextSave("error");

    await chooseFromMenu(required("move-signage"), "move-signage-down");

    expect(names("arrange-list-group:presentation")[0]).toBe("Signage");
    expect(required("settings-navigation-page").textContent).toContain(
      "couldn't be saved, so it was undone",
    );
  });

  it("shows the latest arrangement when someone else changed the groups meanwhile", async () => {
    const { platform } = await render();
    platform.addGroupElsewhere({ id: "outreach", label: "Outreach" });

    await chooseFromMenu(required("move-signage"), "move-signage-down");

    expect(query("arrange-group-outreach")).not.toBeNull();
    expect(required("settings-navigation-page").textContent).toContain("changed somewhere else");
  });
});

describe("moving modules by dragging — a mouse or a finger", () => {
  function pointer(type: string, init: { x: number; y: number; id?: number; kind?: string }) {
    const event = new MouseEvent(type, {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: init.x,
      clientY: init.y,
    });
    Object.defineProperty(event, "pointerId", { value: init.id ?? 1 });
    Object.defineProperty(event, "pointerType", { value: init.kind ?? "touch" });
    return event;
  }

  function stubPosition(element: HTMLElement, top: number, height = 40): void {
    element.getBoundingClientRect = () =>
      ({
        bottom: top + height,
        height,
        left: 0,
        right: 300,
        top,
        width: 300,
        x: 0,
        y: top,
      }) as DOMRect;
  }

  async function drag(handle: HTMLElement, over: HTMLElement, y: number, end = "pointerup") {
    const original = document.elementFromPoint;
    document.elementFromPoint = () => over;
    try {
      await act(async () => {
        handle.dispatchEvent(pointer("pointerdown", { x: 5, y: 5 }));
      });
      await act(async () => {
        handle.dispatchEvent(pointer("pointermove", { x: 50, y }));
      });
      await act(async () => {
        handle.dispatchEvent(pointer(end, { x: 50, y }));
      });
      await settle();
    } finally {
      document.elementFromPoint = original;
    }
  }

  it("drops a module into another group with one save, wherever the finger lets go", async () => {
    const { platform } = await render();
    const target = required("arrange-module-scheduling");
    stubPosition(target, 100);

    // Released over the lower half of Scheduling: after it.
    await drag(required("drag-signage"), target, 130);

    expect(names("arrange-list-group:people-ministry")).toEqual([
      "People",
      "Scheduling",
      "Signage",
      "Check-In",
    ]);
    expect(layoutSaves(platform)).toHaveLength(1);
  });

  it("reorders within a group, before the module it is dropped on", async () => {
    await render();
    const target = required("arrange-module-announcements");
    stubPosition(target, 100);

    // Released over the upper half of Announcements: before it.
    await drag(required("drag-games"), target, 105);

    expect(names("arrange-list-group:presentation")).toEqual([
      "Signage",
      "Games",
      "Announcements",
      "Bible",
    ]);
  });

  it("drops onto an empty group, or onto a group's card, at its end", async () => {
    await render({ groups: [...CHURCH_GROUPS, { id: "outreach", label: "Outreach" }] });

    await drag(required("drag-media"), required("arrange-group-outreach"), 10);

    expect(names("arrange-list-group:outreach")).toEqual(["Media"]);
  });

  it("saves nothing for a drop back where it started, or a drag cancelled", async () => {
    const { platform } = await render();
    const own = required("arrange-module-signage");
    stubPosition(own, 100);

    await drag(required("drag-signage"), own, 105);
    await drag(required("drag-signage"), required("arrange-module-bible"), 0, "pointercancel");

    expect(layoutSaves(platform)).toHaveLength(0);
    expect(names("arrange-list-group:presentation")[0]).toBe("Signage");
  });

  it("puts everything back on Escape mid-drag", async () => {
    const { platform } = await render();
    const original = document.elementFromPoint;
    document.elementFromPoint = () => required("arrange-module-people");
    try {
      await act(async () => {
        required("drag-signage").dispatchEvent(pointer("pointerdown", { x: 5, y: 5 }));
      });
      await act(async () => {
        required("drag-signage").dispatchEvent(pointer("pointermove", { x: 50, y: 300 }));
      });
      expect(query("drop-indicator")).not.toBeNull();
      expect(required("arrange-module-signage").dataset.dragging).toBe("true");
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
      });
      await act(async () => {
        required("drag-signage").dispatchEvent(pointer("pointerup", { x: 50, y: 300 }));
      });
      await settle();
    } finally {
      document.elementFromPoint = original;
    }

    expect(query("drop-indicator")).toBeNull();
    expect(layoutSaves(platform)).toHaveLength(0);
  });

  it("hides the drag handle from assistive technology, which uses the Move menu instead", async () => {
    await render();

    expect(required("drag-signage").getAttribute("aria-hidden")).toBe("true");
    expect(required("drag-signage").getAttribute("tabindex")).toBeNull();
    expect(required("move-signage").getAttribute("aria-label")).toBe("Move Signage");
    expect(required("move-signage").getAttribute("aria-haspopup")).toBe("menu");
  });
});

describe("creating, renaming, and deleting groups", () => {
  it("creates a group with a name and an icon, which starts empty and not in the sidebar", async () => {
    const { platform } = await render();

    await click(required("group-new"));
    await type(required("group-name") as HTMLInputElement, "  Outreach  ");
    await click(required("group-icon-heart-handshake"));
    await submit(required("group-name"));

    const post = platform.writes().find((call) => call.method === "POST");
    expect(post?.body).toEqual({ icon: "heart-handshake", label: "Outreach" });
    expect(query("group-dialog")).toBeNull();
    const card = required("arrange-group-group-new-1");
    expect(card.textContent).toContain("Outreach");
    expect(card.textContent).toContain("No modules yet");
    // Empty, so the everyday sidebar does not draw it.
    expect(query("group-toggle-group-new-1")).toBeNull();
  });

  it("creates a group with the generic folder when no icon is chosen", async () => {
    const { platform } = await render();

    await click(required("group-new"));
    expect((required("group-icon-default") as HTMLInputElement).checked).toBe(true);
    await type(required("group-name") as HTMLInputElement, "Outreach");
    await submit(required("group-name"));

    expect(platform.writes().find((call) => call.method === "POST")?.body).toEqual({
      icon: null,
      label: "Outreach",
    });
  });

  it("asks for a name, keeps names short, and refuses one another group has", async () => {
    const { platform } = await render();
    await click(required("group-new"));
    const name = required("group-name") as HTMLInputElement;

    await submit(name);
    expect(required("group-dialog").textContent).toContain("Give the group a name.");
    await type(name, "x".repeat(61));
    await submit(name);
    expect(required("group-dialog").textContent).toContain("60 characters or fewer");
    await type(name, "presentation");
    await submit(name);
    expect(required("group-dialog").textContent).toContain("Another group already has that name.");
    expect(document.activeElement).toBe(name);
    expect(platform.writes().filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("offers only the platform's own icons, each named", async () => {
    await render();
    await click(required("group-new"));

    const choices = [...required("group-icon-picker").querySelectorAll("input[type=radio]")];
    expect(choices.length).toBeGreaterThan(50);
    for (const choice of choices) {
      const label = choice.closest("label");
      expect(label?.textContent?.trim().length, (choice as HTMLInputElement).value).toBeGreaterThan(
        0,
      );
    }
    expect(required("group-icon-picker").querySelector("input[type=file], img, [src]")).toBeNull();
  });

  it("renames a group and changes its icon, and the sidebar follows", async () => {
    const { platform } = await render();

    await chooseFromMenu(required("group-presentation-actions"), "group-presentation-edit");
    const name = required("group-name") as HTMLInputElement;
    expect(name.value).toBe("Presentation");
    await type(name, "Worship");
    await click(required("group-icon-music"));
    await submit(name);

    expect(platform.writes().find((call) => call.method === "PATCH")).toMatchObject({
      body: { icon: "music", label: "Worship" },
      path: "/api/v1/dashboard/navigation/groups/presentation",
    });
    expect(required("arrange-group-presentation").textContent).toContain("Worship");
    expect(required("group-toggle-presentation").textContent).toContain("Worship");
    expect(required("group-toggle-presentation").querySelector("svg")?.dataset.icon).toBe(
      "group:music",
    );
  });

  it("deletes a group after confirming, returning its modules to Ungrouped", async () => {
    const { platform } = await render();

    await chooseFromMenu(required("group-presentation-actions"), "group-presentation-delete");
    const dialog = required("group-delete-dialog");
    expect(dialog.textContent).toContain("Delete Presentation?");
    expect(dialog.textContent).toContain("4 modules move to Ungrouped");
    expect(dialog.textContent).toContain("No module is removed or turned off");
    const confirm = [...dialog.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete group"),
    );
    await click(confirm as HTMLButtonElement);

    expect(platform.writes().some((call) => call.method === "DELETE")).toBe(true);
    expect(query("arrange-group-presentation")).toBeNull();
    expect(names("arrange-list-ungrouped")).toEqual([
      "Media",
      "Signage",
      "Announcements",
      "Bible",
      "Games",
    ]);
    expect(query("group-toggle-presentation")).toBeNull();
    expect(required("navigation-announcement").textContent).toContain("now in Ungrouped");
  });

  it("deletes nothing when the confirmation is cancelled", async () => {
    const { platform } = await render();

    await chooseFromMenu(required("group-presentation-actions"), "group-presentation-delete");
    const cancel = [...required("group-delete-dialog").querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    await click(cancel as HTMLButtonElement);

    expect(platform.writes()).toEqual([]);
    expect(query("arrange-group-presentation")).not.toBeNull();
  });
});

describe("the Settings landing page", () => {
  it("summarizes the navigation, with the one link that organizes it", async () => {
    await render({ path: "/settings" });

    const card = required("settings-summary-navigation");
    expect(required("settings-summary-navigation-status").textContent).toBe("2 groups");
    expect(card.textContent).toContain("7 modules in groups · 1 on its own");
    expect(required("settings-home-navigation").getAttribute("href")).toBe("/settings/navigation");
  });

  it("says plainly when nothing is grouped yet", async () => {
    await render({ groups: [], path: "/settings" });

    expect(required("settings-summary-navigation-status").textContent).toBe("No groups yet");
    expect(required("settings-summary-navigation").textContent).toContain(
      "8 modules appear on their own in the sidebar.",
    );
  });

  it("is not shown to someone who may not organize the navigation", async () => {
    const { platform } = await render({ path: "/settings", sections: ["displays"] });

    expect(query("settings-summary-navigation")).toBeNull();
    expect(platform.calls.some((call) => call.path.endsWith("/navigation/layout"))).toBe(false);
  });
});

describe("the moves themselves", () => {
  const module = (id: string) => ({
    icon: undefined,
    id,
    name: id.toUpperCase(),
    pages: [],
    state: "running" as const,
  });
  const layout: NavigationLayout = {
    groups: [
      { icon: undefined, id: "a", label: "A", modules: [module("one"), module("two")] },
      { icon: undefined, id: "b", label: "B", modules: [] },
    ],
    ungrouped: [module("three")],
  };
  const ids = (next: NavigationLayout) => ({
    a: next.groups.find((group) => group.id === "a")?.modules.map((entry) => entry.id),
    b: next.groups.find((group) => group.id === "b")?.modules.map((entry) => entry.id),
    ungrouped: next.ungrouped.map((entry) => entry.id),
  });

  it("moves a module within and between containers, never into two", () => {
    expect(ids(moveModule(layout, "one", { groupId: "a" }, 1))).toEqual({
      a: ["two", "one"],
      b: [],
      ungrouped: ["three"],
    });
    expect(ids(moveModule(layout, "three", { groupId: "b" }, 0))).toEqual({
      a: ["one", "two"],
      b: ["three"],
      ungrouped: [],
    });
    expect(ids(moveModule(layout, "two", "ungrouped", 0))).toEqual({
      a: ["one"],
      b: [],
      ungrouped: ["two", "three"],
    });
    const all = moveModule(layout, "one", "ungrouped", 9);
    expect(
      [...all.groups.flatMap((group) => group.modules), ...all.ungrouped].map((m) => m.id).sort(),
    ).toEqual(["one", "three", "two"]);
  });

  it("is the same arrangement when nothing would change", () => {
    expect(moveModule(layout, "one", { groupId: "a" }, 0)).toBe(layout);
    expect(moveModule(layout, "missing", "ungrouped", 0)).toBe(layout);
    expect(moveModule(layout, "one", { groupId: "nope" }, 0)).toBe(layout);
    expect(moveGroup(layout, "a", -1)).toBe(layout);
    expect(moveGroup(layout, "b", 1)).toBe(layout);
  });

  it("moves groups and describes where things are", () => {
    expect(moveGroup(layout, "b", -1).groups.map((group) => group.id)).toEqual(["b", "a"]);
    expect(locateModule(layout, "two")).toEqual({ container: { groupId: "a" }, index: 1 });
    expect(describeModulePlace(layout, "three")).toBe("THREE is in Ungrouped, 1 of 1.");
  });
});
