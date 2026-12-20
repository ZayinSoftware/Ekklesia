import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory, type MemoryHostHistory } from "../src/browser/host-history.js";
import { createMemoryHostViewport } from "../src/browser/host-viewport.js";
import {
  actionFailure,
  type IdentityAction,
  isServerRefusal,
} from "../src/browser/identity-settings.js";
import { createMemorySidebarPreference } from "../src/browser/sidebar-preference.js";
import { NO_SETTINGS_ACCESS } from "../src/host-protocol.js";
import { SIDEBAR_CHOICES } from "../src/installation-protocol.js";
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
 * Settings → General and Branding (ADR 0102 §9, slice S4c), driven through the real `HostApp` so a
 * save is seen where it matters: the page, the sidebar, and the browser tab, all at once.
 *
 * The rules they hold, the maintainer's:
 * - only the server's own refusal, with its code, says nothing changed. No answer, an unreadable
 *   one, a server error, or a proxy's page says the outcome isn't known, hides every control that
 *   could change something, and reads the settings again before offering another change; if that
 *   read fails, only Retry is offered;
 * - a result shown on the page is bound to the revision it was about;
 * - the logo is only ever an image, and removing it asks first, in the product, never the browser.
 */

const apiBaseUrl = "https://api.example.test";
const NAME = "Grace Church";
const OWNER_SECTIONS = ["general", "branding", "email", "displays", "system"];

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
  vi.unstubAllGlobals();
});

interface Rendered {
  readonly platform: InstallationPlatform;
  readonly titles: string[];
  readonly history: MemoryHostHistory;
}

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function render(
  path: string,
  identity: FakeIdentity = {},
  options: { readonly sections?: readonly string[]; readonly owner?: boolean } = {},
): Promise<Rendered> {
  const platform = createInstallationPlatform(identity);
  platform.owner = options.owner ?? true;
  const titles: string[] = [];
  const history = createMemoryHostHistory(path);
  const fetchImplementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const handled = platform.handle(url, init);
    if (handled !== undefined) {
      return handled;
    }
    const pathname = new URL(url).pathname;
    if (pathname === "/api/v1/principal") {
      return Response.json({ kind: "authenticated", userId: "user-1" });
    }
    if (pathname === "/api/v1/dashboard/navigation") {
      return Response.json({ groups: [], ungrouped: [] });
    }
    if (pathname === "/api/v1/dashboard/settings") {
      return Response.json({
        access: NO_SETTINGS_ACCESS,
        modules: [],
        sections: options.sections ?? OWNER_SECTIONS,
      });
    }
    return Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
  }) as unknown as typeof fetch;
  await act(async () => {
    root.render(
      <HostApp
        config={{ apiBaseUrl, fetch: fetchImplementation }}
        history={history}
        setDocumentTitle={(title) => titles.push(title)}
        sidebarPreference={createMemorySidebarPreference()}
        viewport={createMemoryHostViewport(false)}
      />,
    );
    await settle();
  });
  return { history, platform, titles };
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

async function click(target: string | HTMLElement): Promise<void> {
  await act(async () => {
    (typeof target === "string" ? required(target) : target).click();
    await settle();
  });
}

async function typeName(value: string): Promise<void> {
  const field = required("general-name") as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function saveName(): Promise<void> {
  await act(async () => {
    (required("general-name-save") as HTMLButtonElement).form?.requestSubmit();
    await settle();
  });
}

async function chooseFile(file: File): Promise<void> {
  const input = required("branding-logo-file") as HTMLInputElement;
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
  });
}

/** Drags a file over the logo box and drops it there, as a browser does; answers whether the page
 * took the drop from the browser (so the browser never opens the file in its place). */
async function dropFile(file: File | undefined, options: { readonly drop?: boolean } = {}) {
  const box = required("branding-logo-choose");
  const dataTransfer = {
    dropEffect: "none",
    files: file === undefined ? [] : [file],
    types: ["Files"],
  };
  const fire = (type: string): Event => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    box.dispatchEvent(event);
    return event;
  };
  let taken = false;
  await act(async () => {
    fire("dragenter");
    fire("dragover");
    await settle();
  });
  const highlighted = box.dataset.dragging === "true";
  const label = required("branding-logo-choose-label").textContent;
  if (options.drop !== false) {
    await act(async () => {
      taken = fire("drop").defaultPrevented;
      await settle();
    });
  }
  return { dropEffect: dataTransfer.dropEffect, highlighted, label, taken };
}

/** Whether Branding offers the sidebar choice: shown, and not held while something else is saved. */
function sidebarChoiceOffered(): boolean {
  const group = query("branding-sidebar") as HTMLFieldSetElement | null;
  return group !== null && !group.disabled;
}

function sidebarChecked(): string | undefined {
  return (
    query("branding-sidebar")?.querySelector<HTMLInputElement>("input:checked")?.value ?? undefined
  );
}

async function chooseSidebar(value: string): Promise<void> {
  const radio = required(`branding-sidebar-${value}`).querySelector("input") as HTMLInputElement;
  await click(radio);
}

/** Presses a button inside a confirmation dialog by its name. */
async function confirm(dialog: string, label: string): Promise<void> {
  const button = [...required(dialog).querySelectorAll("button")].find(
    (candidate) => candidate.textContent === label,
  );
  if (!button) {
    throw new Error(`no ${label} in ${dialog}`);
  }
  await click(button);
}

function writes(platform: InstallationPlatform) {
  return platform.calls.filter((call) => call.method !== "GET");
}

function png(size = 64): File {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new File([bytes], "logo.png", { type: "image/png" });
}

/** The sidebar's identity card, as the shell shows it now. */
function sidebarCard(): { readonly name?: string; readonly logo?: string } | undefined {
  const brand = query("shell-brand");
  if (brand === null) {
    return undefined;
  }
  const name = brand.querySelector('[data-testid="shell-brand-name"]')?.textContent;
  const logo = brand.querySelector("img")?.getAttribute("src");
  return { ...(name ? { name } : {}), ...(logo ? { logo } : {}) };
}

describe("Settings → General", () => {
  it("saves the church's name, and the sidebar and the tab show it at once", async () => {
    const { platform, titles } = await render("/settings/general");

    expect(required("settings-section-general").querySelector("h1")?.textContent).toBe("General");
    expect((required("general-name") as HTMLInputElement).value).toBe("");
    expect((required("general-name-save") as HTMLButtonElement).disabled).toBe(true);
    expect(sidebarCard()).toBeUndefined();
    expect(titles.at(-1)).toBe("General settings");

    await typeName(`  ${NAME}  `);
    await saveName();

    expect(writes(platform)).toEqual([
      expect.objectContaining({
        body: { name: NAME, revision: 0 },
        method: "PUT",
        path: "/api/v1/installation/settings/name",
      }),
    ]);
    expect(required("general-name-saved").textContent).toContain("shows here now");
    expect((required("general-name") as HTMLInputElement).value).toBe(NAME);
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(titles.at(-1)).toBe(`General settings · ${NAME}`);
    expect(document.activeElement).toBe(required("general-outcome"));
  });

  it("clears the name with an empty field, and every screen goes back to neutral wording", async () => {
    const { platform, titles } = await render("/settings/general", { name: NAME });
    expect(sidebarCard()).toEqual({ name: NAME });

    await typeName("   ");
    await saveName();

    expect(writes(platform)[0]?.body).toEqual({ name: null, revision: 0 });
    expect(required("general-name-cleared").textContent).toContain("Sign in");
    expect(sidebarCard()).toBeUndefined();
    expect(titles.at(-1)).toBe("General settings");
  });

  it("refuses a name that is too long before sending it", async () => {
    const { platform } = await render("/settings/general");

    await typeName("x".repeat(121));
    await saveName();

    expect(writes(platform)).toEqual([]);
    expect(required("settings-section-general").textContent).toContain(
      "The name can be at most 120 characters.",
    );
  });

  it("names the server's refusal on the field, in words, and changes nothing else", async () => {
    const { platform } = await render("/settings/general");
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      body: {
        code: "INSTALLATION_NAME_INVALID",
        refusal: "INSTALLATION_NAME_INVALID_CHARACTER",
      },
      status: 400,
    });

    await typeName("Grace‮Church");
    await saveName();

    expect(required("settings-section-general").textContent).toContain(
      "a character that can't be shown",
    );
    expect(required("settings-section-general").textContent).not.toContain(
      "INSTALLATION_NAME_INVALID",
    );
    expect(query("general-outcome")).toBeNull();
    // Not read again: the server said nothing changed.
    expect(platform.calls.filter((call) => call.path.endsWith("/settings"))).toHaveLength(1);
  });

  it("reads the settings again when someone else changed the name first", async () => {
    const { platform } = await render("/settings/general", { name: "Old Name" });
    platform.changeElsewhere({ name: "Their Name" });

    await typeName(NAME);
    await saveName();

    expect(required("general-action-failure").textContent).toContain("Someone changed this");
    expect((required("general-name") as HTMLInputElement).value).toBe("Their Name");
    expect(sidebarCard()).toEqual({ name: "Their Name" });
    expect(platform.state().name).toBe("Their Name");
  });

  it("says the outcome isn't known after a server error, hides the form, and re-reads before another change", async () => {
    const { platform } = await render("/settings/general");
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The server saved it, then failed before answering.
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      afterChange: true,
      status: 502,
    });
    platform.answerNext("GET /api/v1/installation/settings", { hold: held, status: 200 });

    await typeName(NAME);
    await saveName();

    expect(required("general-action-uncertain").textContent).toContain("may have been made");
    expect(required("general-outcome").textContent).toContain(
      "It isn't known whether the name was saved",
    );
    // Nothing that could change anything until the settings are read again.
    expect(query("general-name-form")).toBeNull();

    await act(async () => {
      release();
      await settle();
    });
    expect((required("general-name") as HTMLInputElement).value).toBe(NAME);
    expect(sidebarCard()).toEqual({ name: NAME });
  });

  it("offers only Retry when that read fails too, and the form again once it works", async () => {
    const { platform } = await render("/settings/general");
    platform.answerNext("PUT /api/v1/installation/settings/name", { reject: true, status: 0 });
    platform.answerNext("GET /api/v1/installation/settings", {
      body: { code: "INSTALLATION_READ_FAILED" },
      status: 503,
    });

    await typeName(NAME);
    await saveName();

    expect(required("general-action-uncertain")).not.toBeNull();
    expect(query("general-name-form")).toBeNull();
    const page = required("settings-section-general");
    expect([...page.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Retry",
    ]);

    await click("general-retry");
    expect(query("general-name-form")).not.toBeNull();
  });

  it("shows a saved notice only while the page shows the name it was about", async () => {
    const { platform } = await render("/settings/general");
    await typeName(NAME);
    await saveName();
    expect(query("general-name-saved")).not.toBeNull();

    // Someone else changes it; this page learns of it when its next save is refused as stale.
    platform.changeElsewhere({ name: "Their Name" });
    await typeName("Another Name");
    await saveName();

    expect(query("general-name-saved")).toBeNull();
    expect((required("general-name") as HTMLInputElement).value).toBe("Their Name");
  });

  it("isn't available to anyone but the owner", async () => {
    await render("/settings/general", {}, { owner: false });

    expect(required("settings-section-general").textContent).toContain(
      "These settings aren't available to you",
    );
    expect(query("general-name-form")).toBeNull();
  });
});

describe("Settings → Branding", () => {
  it("uploads a logo, typed as its file, and the sidebar shows it at once", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "both" });

    expect(query("branding-logo-preview")).toBeNull();
    expect(required("branding-logo-choose-label").textContent).toBe(
      "Drop your logo here or choose a file",
    );
    expect(sidebarCard()).toEqual({ name: NAME });

    await chooseFile(png());

    const [upload] = writes(platform);
    expect(upload).toMatchObject({
      contentType: "image/png",
      method: "PUT",
      path: "/api/v1/installation/settings/logo",
      search: "?revision=0",
    });
    expect(upload?.body).toBeInstanceOf(Blob);
    const logo = `${apiBaseUrl}${platform.logoPath()}`;
    expect(required("branding-logo-preview").getAttribute("src")).toBe(logo);
    expect(required("branding-logo-preview").tagName).toBe("IMG");
    expect(required("branding-logo-saved")).not.toBeNull();
    expect(required("branding-logo-choose-label").textContent).toBe(
      "Drop a new logo here or choose a file",
    );
    expect(sidebarCard()).toEqual({ logo, name: NAME });
    expect(
      required("settings-section-branding").querySelector("svg img, object, iframe"),
    ).toBeNull();
  });

  it("uploads a logo dropped on the logo box, which says so while the file is held over it", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "both" });

    const dropped = await dropFile(png());

    expect(dropped).toMatchObject({
      dropEffect: "copy",
      highlighted: true,
      label: "Drop to upload",
      taken: true,
    });
    expect(writes(platform)).toEqual([
      expect.objectContaining({ method: "PUT", path: "/api/v1/installation/settings/logo" }),
    ]);
    expect(required("branding-logo-preview").getAttribute("src")).toBe(
      `${apiBaseUrl}${platform.logoPath()}`,
    );
    expect(required("branding-logo-choose").dataset.dragging).toBeUndefined();
  });

  it("checks a dropped file as it checks a chosen one", async () => {
    const { platform } = await render("/settings/branding");

    await dropFile(new File(["GIF89a"], "logo.gif", { type: "image/gif" }));

    expect(required("branding-logo-error").textContent).toBe(
      "The logo must be a PNG or SVG image.",
    );
    expect(writes(platform)).toEqual([]);
  });

  it("takes a drop from the browser but ignores it while a change is on its way", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    let release: () => void = () => undefined;
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      hold: new Promise<void>((resolve) => {
        release = resolve;
      }),
      status: 200,
    });
    await chooseSidebar("hidden");
    expect(required("branding-logo-choose").getAttribute("aria-disabled")).toBe("true");

    const dropped = await dropFile(png());

    // Still taken from the browser, so it never opens the file in place of the Dashboard.
    expect(dropped).toMatchObject({ dropEffect: "none", highlighted: false, taken: true });
    expect(writes(platform)).toHaveLength(1);
    // Pressing the box while it waits opens nothing either.
    const picker = vi.spyOn(required("branding-logo-file") as HTMLInputElement, "click");
    await click("branding-logo-choose");
    expect(picker).not.toHaveBeenCalled();

    await act(async () => {
      release();
      await settle();
    });
    expect(required("branding-logo-choose").getAttribute("aria-disabled")).toBeNull();
    await click("branding-logo-choose");
    expect(picker).toHaveBeenCalledTimes(1);
  });

  it("keeps the logo's hint and the sidebar's choices short", async () => {
    await render("/settings/branding", { logo: true, name: NAME });

    expect(required("branding-logo").textContent).toContain("PNG or SVG, up to 256 KB");
    expect(required("branding-logo").textContent).not.toMatch(/script|animation/iu);
    // The panel is titled Sidebar: no choice says it again.
    for (const option of required("branding-sidebar").querySelectorAll("label")) {
      expect(option.textContent).not.toMatch(/sidebar/iu);
    }
  });

  it("refuses a file that can't be a logo before sending it", async () => {
    const { platform } = await render("/settings/branding");

    await chooseFile(new File(["GIF89a"], "logo.gif", { type: "image/gif" }));
    expect(required("branding-logo-error").textContent).toBe(
      "The logo must be a PNG or SVG image.",
    );

    await chooseFile(png(256 * 1024 + 1));
    expect(required("branding-logo-error").textContent).toBe(
      "The logo must be a file of at most 256 KB.",
    );

    await chooseFile(new File([], "logo.png", { type: "image/png" }));
    expect(required("branding-logo-error").textContent).toBe(
      "This file couldn't be read as a PNG or SVG image.",
    );
    expect(writes(platform)).toEqual([]);
  });

  it("sends an SVG with no type of its own as an SVG, by its name", async () => {
    const { platform } = await render("/settings/branding");

    await chooseFile(new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "logo.svg"));

    expect(writes(platform)[0]?.contentType).toBe("image/svg+xml");
  });

  it("names each of the server's refusals of a file in words, and changes nothing", async () => {
    const { platform } = await render("/settings/branding");
    const refusals = [
      [
        { code: "INSTALLATION_LOGO_INVALID", refusal: "INSTALLATION_LOGO_UNSAFE" },
        400,
        "Save it again as a plain SVG, or use a PNG",
      ],
      [
        { code: "INSTALLATION_LOGO_INVALID", refusal: "INSTALLATION_LOGO_TOO_COMPLEX" },
        400,
        "too large or too detailed",
      ],
      [
        { code: "INSTALLATION_LOGO_INVALID", refusal: "INSTALLATION_LOGO_UNSUPPORTED_TYPE" },
        415,
        "must be a PNG or SVG image",
      ],
      [{ code: "REQUEST_BODY_TOO_LARGE" }, 413, "at most 256 KB"],
    ] as const;
    for (const [body, status, words] of refusals) {
      platform.answerNext("PUT /api/v1/installation/settings/logo", { body, status });
      await chooseFile(png());
      expect(required("branding-logo-error").textContent).toContain(words);
      expect(required("settings-section-branding").textContent).not.toContain("INSTALLATION_");
      expect(query("branding-outcome")).toBeNull();
    }
    expect(platform.state().logoDigest).toBeNull();
    // Each refusal said nothing changed, so none was followed by another read.
    expect(platform.calls.filter((call) => call.path.endsWith("/settings"))).toHaveLength(1);
  });

  it("removes the logo only after an in-product confirmation, against the revision read", async () => {
    const native = { alert: vi.fn(), confirm: vi.fn(() => true), prompt: vi.fn(() => null) };
    for (const [name, stub] of Object.entries(native)) {
      vi.stubGlobal(name, stub);
    }
    const { platform } = await render("/settings/branding", {
      logo: true,
      name: NAME,
      sidebar: "logo",
    });
    expect(sidebarCard()?.logo).toBeDefined();

    await click("branding-logo-remove");
    expect(required("branding-remove-dialog").textContent).toContain("Remove the logo?");
    await confirm("branding-remove-dialog", "Cancel");
    expect(writes(platform)).toEqual([]);

    await click("branding-logo-remove");
    await confirm("branding-remove-dialog", "Remove logo");

    expect(writes(platform)).toEqual([
      expect.objectContaining({
        body: { revision: 1 },
        method: "DELETE",
        path: "/api/v1/installation/settings/logo",
      }),
    ]);
    expect(required("branding-logo-removed")).not.toBeNull();
    expect(query("branding-logo-preview")).toBeNull();
    // "Logo only" shows the name until there is a logo again.
    expect(sidebarCard()).toEqual({ name: NAME });
    for (const stub of Object.values(native)) {
      expect(stub).not.toHaveBeenCalled();
    }
  });

  for (const choice of SIDEBAR_CHOICES) {
    it(`saves the sidebar choice "${choice}" as it is picked, and the sidebar follows it at once`, async () => {
      const start = choice === "name" ? "hidden" : "name";
      const { platform } = await render("/settings/branding", {
        logo: true,
        name: NAME,
        sidebar: start,
      });
      // No Save button: picking is the change (issue #296).
      expect(query("branding-sidebar-save")).toBeNull();

      await chooseSidebar(choice);

      expect(writes(platform)).toEqual([
        expect.objectContaining({
          body: { revision: 0, sidebar: choice },
          method: "PUT",
          path: "/api/v1/installation/settings/sidebar",
        }),
      ]);
      expect(required("branding-sidebar-saved").textContent).toBe("Saved");
      expect(query("branding-sidebar-undo")).not.toBeNull();
      expect(
        (required(`branding-sidebar-${choice}`).querySelector("input") as HTMLInputElement).checked,
      ).toBe(true);
      const logo = `${apiBaseUrl}${platform.logoPath()}`;
      expect(sidebarCard()).toEqual(
        choice === "name"
          ? { name: NAME }
          : choice === "logo"
            ? { logo }
            : choice === "both"
              ? { logo, name: NAME }
              : undefined,
      );
      if (choice === "hidden") {
        // The whole card and its space are gone; the toggle keeps the row to itself.
        const top = required("host-sidebar").querySelector(".ek-shell-sidebar__top");
        expect(top?.children).toHaveLength(1);
      }
    });
  }

  it("says the outcome isn't known when the answer is lost, and re-reads before another change", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "logo" });
    platform.answerNext("PUT /api/v1/installation/settings/logo", {
      afterChange: true,
      status: 504,
    });

    await chooseFile(png());

    expect(required("branding-action-uncertain").textContent).toContain("may have been made");
    expect(required("branding-outcome").textContent).toContain(
      "It isn't known whether the logo was saved",
    );
    // Read again: the page now shows the logo the server did save.
    const logo = `${apiBaseUrl}${platform.logoPath()}`;
    expect(required("branding-logo-preview").getAttribute("src")).toBe(logo);
    expect(sidebarCard()).toEqual({ logo });
  });

  it("reads the settings again when the sidebar choice changed elsewhere first", async () => {
    const { platform } = await render("/settings/branding", { name: NAME });
    platform.changeElsewhere({ sidebar: "hidden" });

    await chooseSidebar("both");

    expect(required("branding-action-failure").textContent).toContain("Someone changed this");
    expect(
      (required("branding-sidebar-hidden").querySelector("input") as HTMLInputElement).checked,
    ).toBe(true);
    expect(sidebarCard()).toBeUndefined();
  });

  it("points to General when there's no name to show", async () => {
    await render("/settings/branding");

    expect(required("branding-no-name").textContent).toContain("no church name yet");
    expect(required("branding-set-name").getAttribute("href")).toBe("/settings/general");
  });
});

describe("Settings → Branding saves the sidebar choice as it is picked (issue #296)", () => {
  /** A promise the test settles, to let a held answer reach the page. */
  function later(): { readonly promise: Promise<void>; readonly release: () => Promise<void> } {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((settled) => {
      resolve = settled;
    });
    return {
      promise,
      release: () =>
        act(async () => {
          resolve();
          await settle();
        }),
    };
  }

  function sidebarWrites(platform: InstallationPlatform) {
    return writes(platform).map((call) => call.body);
  }

  it("Undo puts back the choice from before, for everyone, and focus stays on the choice", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    await chooseSidebar("hidden");
    expect(sidebarCard()).toBeUndefined();

    await click("branding-sidebar-undo");

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "hidden" },
      { revision: 1, sidebar: "name" },
    ]);
    expect(platform.state().sidebar).toBe("name");
    expect(sidebarChecked()).toBe("name");
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(required("branding-sidebar-saved").textContent).toBe("Saved");
    expect(document.activeElement).toBe(required("branding-sidebar-name").querySelector("input"));
  });

  it("sends only the newest pick after the one on its way, so the arrow keys don't send one each", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      hold: answer.promise,
      status: 200,
    });

    await chooseSidebar("logo");
    // The choice stays usable while its save is on its way; the logo's controls wait.
    expect(sidebarChoiceOffered()).toBe(true);
    expect(required("branding-logo-choose").getAttribute("aria-disabled")).toBe("true");
    await chooseSidebar("both");
    await chooseSidebar("hidden");
    expect(sidebarChecked()).toBe("hidden");
    expect(sidebarWrites(platform)).toHaveLength(1);

    await answer.release();

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "logo" },
      { revision: 1, sidebar: "hidden" },
    ]);
    expect(platform.state().sidebar).toBe("hidden");
    expect(sidebarChecked()).toBe("hidden");
    expect(sidebarCard()).toBeUndefined();
    expect(required("branding-sidebar-saved").textContent).toBe("Saved");
    expect(required("branding-logo-choose").getAttribute("aria-disabled")).toBeNull();

    // Undo goes back to what was stored before the picks, not to a choice passed on the way.
    await click("branding-sidebar-undo");
    expect(platform.state().sidebar).toBe("name");
  });

  it("picking the stored choice again while one is on its way puts it back, and says Saved", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      hold: answer.promise,
      status: 200,
    });
    await chooseSidebar("hidden");
    await chooseSidebar("name");

    await answer.release();

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "hidden" },
      { revision: 1, sidebar: "name" },
    ]);
    expect(platform.state().sidebar).toBe("name");
    expect(required("branding-sidebar-saved").textContent).toBe("Saved");
    // Nothing to undo: it is as it was.
    expect(query("branding-sidebar-undo")).toBeNull();
  });

  it("leaving straight after a pick still saves it, and the newest pick after it", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      hold: answer.promise,
      status: 200,
    });
    await chooseSidebar("logo");
    await chooseSidebar("hidden");

    await click("select-overview");
    expect(query("settings-section-branding")).toBeNull();
    await answer.release();

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "logo" },
      { revision: 1, sidebar: "hidden" },
    ]);
    expect(platform.state().sidebar).toBe("hidden");
    expect(sidebarCard()).toBeUndefined();
  });

  it("a refusal keeps the pick on screen with Retry, and Retry saves it", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      body: { code: "INVALID_REQUEST" },
      status: 400,
    });

    await chooseSidebar("hidden");

    expect(required("branding-sidebar-failed").textContent).toContain("nothing changed");
    expect(sidebarChecked()).toBe("hidden");
    expect(platform.state().sidebar).toBe("name");
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(query("branding-sidebar-saved")).toBeNull();
    // Named beside the choice, not at the top of the page.
    expect(query("branding-outcome")).toBeNull();

    await click("branding-sidebar-retry");

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "hidden" },
      { revision: 0, sidebar: "hidden" },
    ]);
    expect(platform.state().sidebar).toBe("hidden");
    expect(query("branding-sidebar-failed")).toBeNull();
    expect(required("branding-sidebar-saved").textContent).toBe("Saved");
    expect(sidebarCard()).toBeUndefined();
    expect(document.activeElement).toBe(required("branding-sidebar-hidden").querySelector("input"));
  });

  it("a refusal of one pick still sends the newer pick made meanwhile, after leaving too", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      body: { code: "INVALID_REQUEST" },
      hold: answer.promise,
      status: 400,
    });
    await chooseSidebar("logo");
    await chooseSidebar("hidden");

    await click("select-overview");
    await answer.release();

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "logo" },
      { revision: 0, sidebar: "hidden" },
    ]);
    expect(platform.state().sidebar).toBe("hidden");
    expect(sidebarCard()).toBeUndefined();
  });

  it("a refusal of one pick, then a newer pick back to the stored choice, says nothing was saved", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      body: { code: "INVALID_REQUEST" },
      hold: answer.promise,
      status: 400,
    });
    await chooseSidebar("hidden");
    await chooseSidebar("name");

    await answer.release();

    expect(writes(platform)).toHaveLength(1);
    expect(sidebarChecked()).toBe("name");
    expect(query("branding-sidebar-failed")).toBeNull();
    expect(query("branding-sidebar-saved")).toBeNull();
  });

  it("after a refusal, picking the stored choice again clears it without a request", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      body: { code: "INVALID_REQUEST" },
      status: 400,
    });
    await chooseSidebar("hidden");
    expect(query("branding-sidebar-failed")).not.toBeNull();

    await chooseSidebar("name");

    expect(writes(platform)).toHaveLength(1);
    expect(query("branding-sidebar-failed")).toBeNull();
    expect(query("branding-sidebar-saved")).toBeNull();
    expect(sidebarChecked()).toBe("name");
  });

  it("a lost answer hides the choice, says so at the top, and shows what the read finds", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    const read = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      afterChange: true,
      reject: true,
      status: 0,
    });
    platform.answerNext("GET /api/v1/installation/settings", { hold: read.promise, status: 200 });

    await chooseSidebar("both");

    // No change is offered until the settings are read again.
    expect(query("branding-sidebar")).toBeNull();

    await read.release();

    expect(required("branding-outcome").textContent).toContain(
      "It isn't known whether the sidebar choice was saved",
    );
    expect(sidebarChecked()).toBe("both");
    expect(query("branding-sidebar-saved")).toBeNull();
    expect(query("branding-sidebar-failed")).toBeNull();
    expect(writes(platform)).toHaveLength(1);
  });

  it("a Saved is dropped once the choice changes elsewhere and the page shows that", async () => {
    const { platform } = await render("/settings/general", { name: NAME, sidebar: "name" });
    await click("select-settings-branding");
    await chooseSidebar("hidden");
    expect(query("branding-sidebar-saved")).not.toBeNull();

    // Another tab changes the choice; General's save answers with it, and the shell shows it.
    platform.changeElsewhere({ sidebar: "logo" });
    await click("select-settings-general");
    await typeName("Grace Fellowship");
    await saveName();
    await click("select-settings-branding");

    expect(sidebarChecked()).toBe("logo");
    expect(query("branding-sidebar-saved")).toBeNull();
  });
});

describe("which answers say that nothing changed", () => {
  // Every refusal S4b's routes, and the middleware in front of them, make before writing anything.
  const BEFORE_ANY_CHANGE = [
    [403, "CROSS_SITE_REQUEST_REFUSED"],
    [403, "UNTRUSTED_ORIGIN"],
    [403, "AUTHORIZATION_DENIED"],
    [413, "REQUEST_BODY_TOO_LARGE"],
    [400, "INVALID_REQUEST"],
    [400, "INSTALLATION_REVISION_INVALID"],
    [409, "INSTALLATION_CHANGED"],
  ] as const;
  const VALUE_REFUSED: Readonly<Record<IdentityAction, readonly (readonly [number, string])[]>> = {
    name: [[400, "INSTALLATION_NAME_INVALID"]],
    "remove-logo": [],
    sidebar: [[400, "INSTALLATION_SIDEBAR_INVALID"]],
    upload: [
      [400, "INSTALLATION_LOGO_INVALID"],
      [415, "INSTALLATION_LOGO_INVALID"],
    ],
  };
  // Anything else: a code the shell doesn't know, a known code with another status or on another
  // route, a status a client or proxy can make up, or no answer at all.
  const UNKNOWN = [
    [400, "INSTALLATION_SOMETHING_NEW"],
    [401, "AUTHENTICATION_REQUIRED"],
    [403, "SOMETHING_ELSE"],
    [404, "NOT_FOUND"],
    [408, "REQUEST_TIMEOUT"],
    [409, "CONFLICT"],
    [422, "INSTALLATION_NAME_INVALID"],
    [429, "RATE_LIMITED"],
    [413, "PAYLOAD_TOO_LARGE"],
    [500, "INTERNAL_ERROR"],
    [503, "INSTALLATION_WRITE_FAILED"],
    [0, "HOST_REQUEST_FAILED"],
    [200, "HOST_RESPONSE_INVALID"],
  ] as const;
  const ACTIONS: readonly IdentityAction[] = ["name", "sidebar", "upload", "remove-logo"];

  for (const action of ACTIONS) {
    it(`${action}: only the listed refusals say nothing changed; anything else is unknown`, () => {
      for (const [status, code] of [...BEFORE_ANY_CHANGE, ...VALUE_REFUSED[action]]) {
        const failure = actionFailure({ code, status }, action);
        expect(isServerRefusal({ code, status }, action), `${status} ${code}`).toBe(true);
        expect(failure.uncertain, `${status} ${code}`).toBe(false);
        expect(failure.reload, `${status} ${code}`).toBe(code === "INSTALLATION_CHANGED");
      }
      const otherRoutes = ACTIONS.filter((other) => other !== action).flatMap(
        (other) => VALUE_REFUSED[other],
      );
      for (const [status, code] of [...UNKNOWN, ...otherRoutes]) {
        if (VALUE_REFUSED[action].some(([s, c]) => s === status && c === code)) {
          continue;
        }
        const failure = actionFailure({ code, status }, action);
        expect(isServerRefusal({ code, status }, action), `${status} ${code}`).toBe(false);
        expect(failure.uncertain, `${status} ${code}`).toBe(true);
        expect(failure.reload, `${status} ${code}`).toBe(true);
        expect(failure.title).toMatch(/^It isn't known whether/u);
      }
    });
  }

  it("treats a 4xx with a code it doesn't know as an unknown outcome on the page, and re-reads", async () => {
    const { platform } = await render("/settings/general");
    // A refusal this shell has no record of, after the server had saved the name.
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      afterChange: true,
      body: { code: "INSTALLATION_NAME_SOMETHING_NEW" },
      status: 400,
    });

    await typeName(NAME);
    await saveName();

    expect(required("general-action-uncertain").textContent).toContain("may have been made");
    expect(query("general-action-failure")).toBeNull();
    // Read again: the page and the sidebar show the name the server did save.
    expect(
      platform.calls.filter((call) => call.path === "/api/v1/installation/settings"),
    ).toHaveLength(2);
    expect((required("general-name") as HTMLInputElement).value).toBe(NAME);
    expect(sidebarCard()).toEqual({ name: NAME });
  });

  it("does the same for a logo answered with a status the routes never send", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "logo" });
    platform.answerNext("PUT /api/v1/installation/settings/logo", {
      afterChange: true,
      body: { code: "INSTALLATION_LOGO_INVALID", refusal: "INSTALLATION_LOGO_INVALID" },
      status: 422,
    });

    await chooseFile(png());

    expect(required("branding-action-uncertain").textContent).toContain("may have been made");
    expect(query("branding-logo-error")).toBeNull();
    const logo = `${apiBaseUrl}${platform.logoPath()}`;
    expect(required("branding-logo-preview").getAttribute("src")).toBe(logo);
  });
});

describe("leaving a page while its change is on its way", () => {
  /** A promise the test settles, to let a slow answer reach the page. */
  function later(): { readonly promise: Promise<void>; readonly release: () => Promise<void> } {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((settled) => {
      resolve = settled;
    });
    return {
      promise,
      release: () =>
        act(async () => {
          resolve();
          await settle();
        }),
    };
  }

  it("a name saved on General, answered after Branding changed the sidebar, can't put back the old choice", async () => {
    const { platform, titles } = await render("/settings/general", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      deliver: answer.promise,
      status: 200,
    });
    await typeName("Grace Fellowship");
    await saveName();
    expect(required("general-name-save").textContent).toBe("Saving…");

    // Off to Branding while the answer is on its way. The save was made, so Branding reads it.
    await click("select-settings-branding");
    expect(query("settings-section-branding")).not.toBeNull();
    expect(sidebarCard()).toEqual({ name: "Grace Fellowship" });
    await chooseSidebar("hidden");
    expect(sidebarCard()).toBeUndefined();

    // General's answer arrives now, carrying the sidebar choice from before Branding's change.
    await answer.release();

    expect(sidebarCard()).toBeUndefined();
    expect(titles.at(-1)).toBe("Branding settings · Grace Fellowship");
    expect(
      (required("branding-sidebar-hidden").querySelector("input") as HTMLInputElement).checked,
    ).toBe(true);
    expect(platform.state()).toMatchObject({ name: "Grace Fellowship", sidebar: "hidden" });
  });

  it("a choice saved on Branding, answered after General changed the name, can't put back the old name", async () => {
    const { platform, titles } = await render("/settings/branding", {
      name: NAME,
      sidebar: "name",
    });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      deliver: answer.promise,
      status: 200,
    });
    await chooseSidebar("hidden");
    expect(required("branding-sidebar-saving").textContent).toBe("Saving…");

    // Off to General while the answer is on its way. The choice was made, so General reads it.
    await click("select-settings-general");
    expect(query("settings-section-general")).not.toBeNull();
    expect(sidebarCard()).toBeUndefined();
    await typeName("Grace Fellowship");
    await saveName();
    expect(titles.at(-1)).toBe("General settings · Grace Fellowship");

    // Branding's answer arrives now, carrying the name from before General's change.
    await answer.release();

    expect(titles.at(-1)).toBe("General settings · Grace Fellowship");
    expect((required("general-name") as HTMLInputElement).value).toBe("Grace Fellowship");
    expect(sidebarCard()).toBeUndefined();
    expect(platform.state()).toMatchObject({ name: "Grace Fellowship", sidebar: "hidden" });
  });

  it("still shows a change answered after leaving, when nothing newer has been seen", async () => {
    const { platform, titles } = await render("/settings/general", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      deliver: answer.promise,
      status: 200,
    });
    await typeName("Grace Fellowship");
    await saveName();

    await click("select-overview");
    expect(query("settings-section-general")).toBeNull();
    expect(sidebarCard()).toEqual({ name: NAME });

    await answer.release();

    expect(sidebarCard()).toEqual({ name: "Grace Fellowship" });
    expect(titles.at(-1)).toMatch(/ · Grace Fellowship$/u);
    // A page that is gone reads nothing more of its own.
    expect(
      platform.calls.filter((call) => call.path === "/api/v1/installation/settings"),
    ).toHaveLength(1);
  });
});

describe("the Settings landing page", () => {
  it("says what the church's name and branding are, from one read", async () => {
    const { platform } = await render("/settings", { logo: true, name: NAME, sidebar: "both" });

    expect(required("settings-summary-general-status").textContent).toBe(`Church name: ${NAME}`);
    expect(required("settings-summary-branding-status").textContent).toBe(
      "Logo added · Sidebar: name and logo",
    );
    expect(platform.calls.filter((call) => call.path.endsWith("/settings"))).toHaveLength(1);
  });

  it("doesn't read them for someone who can't open them", async () => {
    const { platform } = await render("/settings", { name: NAME }, { sections: ["displays"] });

    expect(query("settings-summary-general")).toBeNull();
    expect(platform.calls.filter((call) => call.path.endsWith("/settings"))).toHaveLength(0);
  });
});

describe("a change whose answer is lost after the owner left its page", () => {
  /** A promise the test settles, to let something held reach the page. */
  function later(): { readonly promise: Promise<void>; readonly release: () => Promise<void> } {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((settled) => {
      resolve = settled;
    });
    return {
      promise,
      release: () =>
        act(async () => {
          resolve();
          await settle();
        }),
    };
  }

  /** The buttons on a page, by their words. */
  function buttons(page: string): (string | null)[] {
    return [...required(page).querySelectorAll("button")].map((button) => button.textContent);
  }

  function settingsReads(platform: InstallationPlatform): number {
    return platform.calls.filter((call) => call.path === "/api/v1/installation/settings").length;
  }

  /**
   * Saves a name on General that the server makes only once `commit` is released, and whose answer
   * is then lost; and goes to Branding while it is on its way.
   */
  async function saveNameThenOpenBranding(platform: InstallationPlatform) {
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      afterChange: true,
      hold: commit.promise,
      reject: true,
      status: 0,
    });
    await typeName(NAME);
    await saveName();
    expect(required("general-name-save").textContent).toBe("Saving…");

    await click("select-settings-branding");
    // Branding read the settings before the name was made: no name yet, and every control.
    expect(required("branding-no-name")).not.toBeNull();
    expect(sidebarChoiceOffered()).toBe(true);
    expect(sidebarCard()).toBeUndefined();
    return commit;
  }

  it("General's name: Branding offers no change until a new read, and then shows it, as the shell does", async () => {
    const { platform, titles } = await render("/settings/general", { sidebar: "name" });
    const commit = await saveNameThenOpenBranding(platform);
    const read = later();
    platform.answerNext("GET /api/v1/installation/settings", { hold: read.promise, status: 200 });

    await commit.release();

    expect(platform.state().name).toBe(NAME);
    // The outcome isn't known: Branding hides every control until the settings are read again.
    expect(query("branding-sidebar")).toBeNull();
    expect(query("branding-logo-choose")).toBeNull();
    expect(buttons("settings-section-branding")).toEqual([]);
    // General isn't brought back to say so.
    expect(query("settings-section-general")).toBeNull();
    expect(query("general-action-uncertain")).toBeNull();

    await read.release();

    expect(query("branding-no-name")).toBeNull();
    expect(sidebarChoiceOffered()).toBe(true);
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(titles.at(-1)).toBe(`Branding settings · ${NAME}`);
    // General's read, Branding's, and the one after the lost answer.
    expect(settingsReads(platform)).toBe(3);
    expect(writes(platform)).toHaveLength(1);
  });

  it("General's name: when that read fails, Branding offers only Retry, which shows the name", async () => {
    const { platform, titles } = await render("/settings/general", { sidebar: "name" });
    const commit = await saveNameThenOpenBranding(platform);
    platform.answerNext("GET /api/v1/installation/settings", {
      body: { code: "INSTALLATION_READ_FAILED" },
      status: 503,
    });

    await commit.release();

    expect(required("settings-section-branding").textContent).toContain(
      "Branding could not be loaded",
    );
    expect(buttons("settings-section-branding")).toEqual(["Retry"]);
    expect(sidebarCard()).toBeUndefined();

    await click("branding-retry");

    expect(query("branding-no-name")).toBeNull();
    expect(sidebarChoiceOffered()).toBe(true);
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(titles.at(-1)).toBe(`Branding settings · ${NAME}`);
  });

  it("Branding's sidebar choice: General offers no change until a new read, and the shell then hides the card", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      afterChange: true,
      hold: commit.promise,
      reject: true,
      status: 0,
    });
    await chooseSidebar("hidden");
    expect(required("branding-sidebar-saving").textContent).toBe("Saving…");

    await click("select-settings-general");
    expect(query("general-name-form")).not.toBeNull();
    expect(sidebarCard()).toEqual({ name: NAME });
    const read = later();
    platform.answerNext("GET /api/v1/installation/settings", { hold: read.promise, status: 200 });

    await commit.release();

    expect(platform.state().sidebar).toBe("hidden");
    expect(query("general-name-form")).toBeNull();
    expect(buttons("settings-section-general")).toEqual([]);
    expect(query("settings-section-branding")).toBeNull();

    await read.release();

    expect(query("general-name-form")).not.toBeNull();
    expect(sidebarCard()).toBeUndefined();
    expect(query("shell-brand")).toBeNull();
  });

  it("the shell still reads for it once the owner has left Settings, and the sidebar shows the name", async () => {
    const { platform, titles } = await render("/settings/general", { sidebar: "name" });
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      afterChange: true,
      hold: commit.promise,
      reject: true,
      status: 0,
    });
    await typeName(NAME);
    await saveName();
    await click("select-overview");
    expect(sidebarCard()).toBeUndefined();

    await commit.release();

    expect(sidebarCard()).toEqual({ name: NAME });
    expect(titles.at(-1)).toMatch(new RegExp(` · ${NAME}$`, "u"));
    expect(settingsReads(platform)).toBe(2);
  });

  it("a page opened after that read failed reads again before it offers a change", async () => {
    const { history, platform } = await render("/settings/general", { sidebar: "name" });
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      afterChange: true,
      hold: commit.promise,
      reject: true,
      status: 0,
    });
    platform.answerNext("GET /api/v1/installation/settings", {
      body: { code: "INSTALLATION_READ_FAILED" },
      status: 503,
    });
    await typeName(NAME);
    await saveName();
    await click("select-overview");

    await commit.release();
    expect(sidebarCard()).toBeUndefined();

    await act(async () => {
      history.push("/settings/branding");
      await settle();
    });

    expect(query("branding-no-name")).toBeNull();
    expect(sidebarChoiceOffered()).toBe(true);
    expect(sidebarCard()).toEqual({ name: NAME });
  });
});
