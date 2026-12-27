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
import { SHELL_STYLESHEET } from "../src/browser/shell-styles.js";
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
 * Settings → Branding (ADR 0102 §9, slice S4c; ADR 0129, ADR 0133): the church's name and its two
 * logos, the Logo and the Icon, and what the top of the sidebar shows, which is set at the top of Settings → Navigation (ADR 0134). Driven
 * through the real `HostApp` so a save is seen where it matters: the page, the sidebar, and the
 * browser tab, all at once.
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
const OWNER_SECTIONS = ["branding", "email", "displays", "navigation", "system"];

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
  options: {
    readonly sections?: readonly string[];
    readonly owner?: boolean;
    /** What Settings → Navigation's arrangement holds. */
    readonly layout?: unknown;
  } = {},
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
    if (pathname === "/api/v1/dashboard/navigation/layout") {
      return Response.json(options.layout ?? { groups: [], ungrouped: [] });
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

/** Types into the church's name, as the owner does: the field has focus, and nothing is sent. */
async function typeName(value: string): Promise<void> {
  const field = required("branding-name") as HTMLInputElement;
  await act(async () => {
    field.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Leaves the name's field, which completes the name. */
async function leaveName(): Promise<void> {
  await act(async () => {
    (required("branding-name") as HTMLInputElement).blur();
    await settle();
  });
}

/** Presses Enter in the name's field: its form's implicit submission. */
async function enterName(): Promise<void> {
  await act(async () => {
    (required("branding-name") as HTMLInputElement).form?.requestSubmit();
    await settle();
  });
}

async function escapeName(): Promise<void> {
  await act(async () => {
    required("branding-name").dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
    );
    await settle();
  });
}

/** The buttons inside an element, by their words. */
function buttonsIn(testId: string): (string | null)[] {
  return [...required(testId).querySelectorAll("button")].map((button) => button.textContent);
}

/** Which logo: the Logo (the full one) or the Icon (the compact one), by its test ids' stem. */
type LogoStem = "branding-logo" | "branding-compact-logo";

async function chooseFile(file: File, stem: LogoStem = "branding-logo"): Promise<void> {
  const input = required(`${stem}-file`) as HTMLInputElement;
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
  });
}

/** Drags a file over the logo's tile (or another drop target) and drops it there, as a browser
 * does; answers whether the page took the drop from the browser (so the browser never opens the file
 * in its place). */
async function dropFile(
  file: File | undefined,
  options: { readonly drop?: boolean; readonly on?: string } = {},
) {
  const box = required(options.on ?? "branding-logo-tile");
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
  // Nothing is spelled out while a file is held over it: the highlight says it.
  const words = box.textContent;
  if (options.drop !== false) {
    await act(async () => {
      taken = fire("drop").defaultPrevented;
      await settle();
    });
  }
  return { dropEffect: dataTransfer.dropEffect, highlighted, taken, words };
}

/** Opens the upload dialog from a logo's tile. */
async function openUpload(stem: LogoStem = "branding-logo"): Promise<void> {
  await click(`${stem}-choose`);
  required("branding-upload");
}

/** Opens Settings → Navigation, as the owner does from Settings. */
async function openNavigation(history: MemoryHostHistory): Promise<void> {
  await act(async () => {
    history.push("/settings/navigation");
    await settle();
  });
}

/** Opens Settings → Branding. */
async function openBranding(history: MemoryHostHistory): Promise<void> {
  await act(async () => {
    history.push("/settings/branding");
    await settle();
  });
}

/** Whether Navigation offers the sidebar choice: shown, and not held while something else is saved. */
function sidebarChoiceOffered(): boolean {
  const group = query("sidebar-choice") as HTMLFieldSetElement | null;
  return group !== null && !group.disabled;
}

function sidebarChecked(): string | undefined {
  return (
    query("sidebar-choice")?.querySelector<HTMLInputElement>("input:checked")?.value ?? undefined
  );
}

async function chooseSidebar(value: string): Promise<void> {
  const radio = required(`sidebar-choice-${value}`).querySelector("input") as HTMLInputElement;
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

/** The sidebar's card while the church has set nothing and shows its name: the product's stands in
 * (ADR 0144). */
const STAND_IN = Object.freeze({ name: "Ekklesia" });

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

describe("Settings → Branding: the church's name (ADR 0129)", () => {
  it("keeps one width while the name is typed, and offers no earlier entries over it", async () => {
    await render("/settings/branding", { name: NAME });
    const input = required("branding-name") as HTMLInputElement;
    // The church's name, not the owner's own details: the browser lists no earlier entries.
    expect(input.getAttribute("autocomplete")).toBe("off");

    /** The stylesheet's own rule for a selector. */
    const rule = (selector: string): string => {
      const start = SHELL_STYLESHEET.indexOf(`\n${selector} {`);
      expect(start).toBeGreaterThanOrEqual(0);
      return SHELL_STYLESHEET.slice(start, SHELL_STYLESHEET.indexOf("\n}", start + 1));
    };
    // Shown, the field is as wide as the name (its unseen sizer); edited, it has the row's width
    // and no sizer, so it never grows key by key and the browser never scrolls the words away.
    expect(rule(".ek-shell-name-edit::after")).toContain("content: attr(data-value)");
    expect(rule(".ek-shell-name-field:focus-within")).toMatch(/flex: 1 1 /u);
    expect(rule(".ek-shell-name-edit:focus-within")).toMatch(/width: calc\(100% \+ /u);
    expect(rule(".ek-shell-name-edit:focus-within::after")).toContain("content: none");
  });

  it("saves the name once the owner leaves the field, never while they type, and the sidebar and the tab show it at once", async () => {
    const { platform, titles } = await render("/settings/branding");

    expect(required("settings-section-branding").querySelector("h1")?.textContent).toBe("Branding");
    expect((required("branding-name") as HTMLInputElement).value).toBe("");
    expect(sidebarCard()).toEqual(STAND_IN);
    expect(titles.at(-1)).toBe("Branding settings · Ekklesia");

    await typeName(`  ${NAME}  `);
    // Half a name is never applied for everyone (DESIGN §2.8).
    expect(writes(platform)).toEqual([]);
    expect(query("branding-name-saving")).toBeNull();

    await leaveName();

    expect(writes(platform)).toEqual([
      expect.objectContaining({
        body: { name: NAME, revision: 0 },
        method: "PUT",
        path: "/api/v1/installation/settings/name",
      }),
    ]);
    expect(required("branding-name-saved").textContent).toBe("Saved");
    expect((required("branding-name") as HTMLInputElement).value).toBe(NAME);
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(titles.at(-1)).toBe(`Branding settings · ${NAME}`);
    // No Save button: only Undo, which puts back no name.
    expect(buttonsIn("branding-name-form")).toEqual(["Undo"]);
  });

  it("saves it on Enter too, and leaving the field afterwards sends nothing more", async () => {
    const { platform } = await render("/settings/branding", { name: "Old Name" });

    await typeName(NAME);
    await enterName();
    expect(writes(platform).map((call) => call.body)).toEqual([{ name: NAME, revision: 0 }]);

    await leaveName();
    expect(writes(platform)).toHaveLength(1);
    expect(platform.state().name).toBe(NAME);
  });

  it("Undo puts back the name from before, for everyone, and focus goes back to the field", async () => {
    const { platform } = await render("/settings/branding", { name: NAME });
    await typeName("Grace Fellowship");
    await leaveName();
    expect(sidebarCard()).toEqual({ name: "Grace Fellowship" });

    await click("branding-name-undo");

    expect(writes(platform).map((call) => call.body)).toEqual([
      { name: "Grace Fellowship", revision: 0 },
      { name: NAME, revision: 1 },
    ]);
    expect((required("branding-name") as HTMLInputElement).value).toBe(NAME);
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(required("branding-name-saved").textContent).toBe("Saved");
    expect(document.activeElement).toBe(required("branding-name"));
  });

  it("clears the name with an empty field, and the product's stands in for it again (ADR 0144)", async () => {
    const { platform, titles } = await render("/settings/branding", { name: NAME });
    expect(sidebarCard()).toEqual({ name: NAME });

    await typeName("   ");
    await leaveName();

    expect(writes(platform)[0]?.body).toEqual({ name: null, revision: 0 });
    expect((required("branding-name") as HTMLInputElement).value).toBe("");
    expect(sidebarCard()).toEqual(STAND_IN);
    expect(titles.at(-1)).toBe("Branding settings · Ekklesia");
  });

  it("says a name is too long while it is typed, and never sends it", async () => {
    const { platform } = await render("/settings/branding");

    await typeName("x".repeat(121));
    expect(required("branding-name-form").textContent).toContain(
      "The name can be at most 120 characters.",
    );
    await leaveName();

    expect(writes(platform)).toEqual([]);
    expect((required("branding-name") as HTMLInputElement).value).toBe("x".repeat(121));
  });

  it("names the server's refusal on the field, keeps what was typed, and sends the name once it is changed", async () => {
    const { platform } = await render("/settings/branding");
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      body: {
        code: "INSTALLATION_NAME_INVALID",
        refusal: "INSTALLATION_NAME_INVALID_CHARACTER",
      },
      status: 400,
    });

    await typeName("Grace\u202eChurch");
    await leaveName();

    const form = required("branding-name-form");
    expect(form.textContent).toContain("a character that can't be shown");
    expect(form.textContent).not.toContain("INSTALLATION_NAME_INVALID");
    expect((required("branding-name") as HTMLInputElement).value).toBe("Grace\u202eChurch");
    // The server would refuse it again, so there is no Retry: the owner changes the name.
    expect(buttonsIn("branding-name-form")).toEqual([]);
    expect(query("branding-outcome")).toBeNull();
    // Not read again: the server said nothing changed.
    expect(platform.calls.filter((call) => call.path.endsWith("/settings"))).toHaveLength(1);

    await typeName(NAME);
    expect(form.textContent).not.toContain("a character that can't be shown");
    await leaveName();

    expect(writes(platform).map((call) => call.body)).toEqual([
      { name: "Grace\u202eChurch", revision: 0 },
      { name: NAME, revision: 0 },
    ]);
    expect(required("branding-name-saved").textContent).toBe("Saved");
  });

  it("Escape puts back the stored name, and nothing is sent", async () => {
    const { platform } = await render("/settings/branding", { name: NAME });

    await typeName("Grace Fellowsh");
    await escapeName();
    expect((required("branding-name") as HTMLInputElement).value).toBe(NAME);
    await leaveName();

    expect(writes(platform)).toEqual([]);
  });

  it("sends a name once, even when the server keeps it spelled another way", async () => {
    const { platform } = await render("/settings/branding");
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      body: {
        compactLogo: null,
        compactLogoRevision: 0,
        logo: null,
        logoRevision: 0,
        name: "GRACE CHURCH",
        nameRevision: 1,
        sidebar: "name",
        sidebarRevision: 0,
      },
      status: 200,
    });

    await typeName(NAME);
    await leaveName();

    expect(writes(platform)).toHaveLength(1);
    expect((required("branding-name") as HTMLInputElement).value).toBe("GRACE CHURCH");
    expect(required("branding-name-saved").textContent).toBe("Saved");
  });

  it("reads the settings again when someone else changed the name first", async () => {
    const { platform } = await render("/settings/branding", { name: "Old Name" });
    platform.changeElsewhere({ name: "Their Name" });

    await typeName(NAME);
    await leaveName();

    expect(required("branding-action-failure").textContent).toContain("Someone changed this");
    expect((required("branding-name") as HTMLInputElement).value).toBe("Their Name");
    expect(sidebarCard()).toEqual({ name: "Their Name" });
    expect(platform.state().name).toBe("Their Name");
  });

  it("keeps reading the settings again after a name conflict when the sidebar's slower save answers meanwhile", async () => {
    const { history, platform } = await render("/settings/navigation", {
      name: "Old Name",
      sidebar: "name",
    });
    let deliver: () => void = () => undefined;
    const delivered = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    let release: () => void = () => undefined;
    const read = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The sidebar's save is made now, on Navigation, but its answer, carrying the name as it was
    // then, is slow; the owner goes on to Branding meanwhile.
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      deliver: delivered,
      status: 200,
    });
    await chooseSidebar("both");
    await openBranding(history);
    platform.answerNext("GET /api/v1/installation/settings", { hold: read, status: 200 });
    platform.changeElsewhere({ name: "Their Name" });
    await typeName(NAME);
    await leaveName();

    // The name was refused as stale, and the page reads the settings again.
    expect(query("branding-name-form")).toBeNull();

    await act(async () => {
      deliver();
      await settle();
    });
    // The sidebar's answer neither ends that read nor stands in for it.
    expect(query("branding-name-form")).toBeNull();

    await act(async () => {
      release();
      await settle();
    });
    expect(required("branding-action-failure").textContent).toContain("Someone changed this");
    expect((required("branding-name") as HTMLInputElement).value).toBe("Their Name");
    expect(sidebarCard()).toEqual({ name: "Their Name" });

    // The next name names the revision the read gave, so it saves.
    await typeName("Grace Fellowship");
    await leaveName();

    expect(writes(platform).at(-1)?.body).toEqual({ name: "Grace Fellowship", revision: 1 });
    expect(platform.state()).toMatchObject({ name: "Grace Fellowship", sidebar: "both" });
    expect(required("branding-name-saved").textContent).toBe("Saved");

    await openNavigation(history);
    expect(sidebarChecked()).toBe("both");
  });

  it("says the outcome isn't known after a server error, hides the page's controls, and re-reads before another change", async () => {
    const { platform } = await render("/settings/branding");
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
    await leaveName();

    // Nothing that could change anything until the settings are read again.
    expect(query("branding-name-form")).toBeNull();
    expect(query("branding-logo-choose")).toBeNull();

    await act(async () => {
      release();
      await settle();
    });
    expect(required("branding-action-uncertain").textContent).toContain("may have been made");
    expect(required("branding-outcome").textContent).toContain(
      "It isn't known whether the name was saved",
    );
    expect((required("branding-name") as HTMLInputElement).value).toBe(NAME);
    expect(query("branding-name-saved")).toBeNull();
    expect(sidebarCard()).toEqual({ name: NAME });
  });

  it("offers only Retry when that read fails too, and the page again once it works", async () => {
    const { platform } = await render("/settings/branding");
    platform.answerNext("PUT /api/v1/installation/settings/name", { reject: true, status: 0 });
    platform.answerNext("GET /api/v1/installation/settings", {
      body: { code: "INSTALLATION_READ_FAILED" },
      status: 503,
    });

    await typeName(NAME);
    await leaveName();

    expect(required("settings-section-branding").textContent).toContain(
      "Branding could not be loaded",
    );
    expect(query("branding-name-form")).toBeNull();
    expect(buttonsIn("settings-section-branding")).toEqual(["Retry"]);

    await click("branding-retry");
    expect(query("branding-name-form")).not.toBeNull();
  });

  it("isn't available to anyone but the owner", async () => {
    await render("/settings/branding", {}, { owner: false });

    expect(required("settings-section-branding").textContent).toContain(
      "These settings aren't available to you",
    );
    expect(query("branding-name-form")).toBeNull();
  });
});

describe("Settings → Branding: the logo", () => {
  it("uploads a logo through the upload dialog, typed as its file, and the sidebar shows it at once", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "both" });

    // An empty tile is one button, named for what it does; nothing else is spelled out.
    expect(query("branding-logo-preview")).toBeNull();
    expect(required("branding-logo-choose-label").textContent).toBe("Upload logo");
    expect(required("branding-logo-tile").textContent).toBe("Upload logo");
    expect(sidebarCard()).toEqual({ name: NAME });

    await openUpload();
    // Which files it takes is said in the dialog, and only there.
    expect(required("branding-upload").querySelector("h2")?.textContent).toBe("Upload logo");
    expect(required("branding-upload").textContent).toContain("PNG or SVG, up to 256 KB");
    const picker = vi.spyOn(required("branding-logo-file") as HTMLInputElement, "click");
    await click("branding-upload-choose");
    expect(picker).toHaveBeenCalledTimes(1);

    await chooseFile(png());

    const [upload] = writes(platform);
    expect(upload).toMatchObject({
      contentType: "image/png",
      method: "PUT",
      path: "/api/v1/installation/settings/logo",
      search: "?revision=0",
    });
    expect(upload?.body).toBeInstanceOf(Blob);
    // Saved: the dialog closes, and focus is on the tile's upload button, which takes the next one.
    expect(query("branding-upload")).toBeNull();
    const logo = `${apiBaseUrl}${platform.logoPath()}`;
    expect(required("branding-logo-preview").getAttribute("src")).toBe(logo);
    expect(required("branding-logo-preview").tagName).toBe("IMG");
    expect(required("branding-logo-saved").textContent).toBe("Saved");
    expect(document.activeElement).toBe(required("branding-logo-choose"));
    expect(sidebarCard()).toEqual({ logo, name: NAME });
    expect(
      required("settings-section-branding").querySelector("svg img, object, iframe"),
    ).toBeNull();
  });

  it("draws no tag beside the round buttons, on hover or focus: one would cover the other", async () => {
    await render("/settings/branding", { logo: true, name: NAME });

    for (const testId of ["branding-logo-choose", "branding-logo-remove"]) {
      const button = required(testId);
      await act(async () => {
        button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        button.dispatchEvent(new MouseEvent("mouseenter"));
        button.focus();
        await settle();
      });
      expect(document.activeElement).toBe(button);
      expect(document.querySelector(".ek-shell-tooltip, [role='tooltip']")).toBeNull();
      expect(button.getAttribute("aria-label")).toBe(
        testId === "branding-logo-choose" ? "Upload logo" : "Remove logo",
      );
    }
  });

  it("puts round upload and remove buttons over the logo, named but never spelled out", async () => {
    await render("/settings/branding", { logo: true, name: NAME });

    const tile = required("branding-logo-tile");
    const actions = [...tile.querySelectorAll("button")];
    expect(actions.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Upload logo",
      "Remove logo",
    ]);
    // Icons only: no word is drawn on the tile, so it shows the logo and nothing else.
    expect(tile.textContent).toBe("");
    expect(required("settings-section-branding").textContent).not.toMatch(
      /replace|PNG|SVG|256 KB|Enter|Esc/u,
    );
    // They float over the logo, in its tile, beside the image rather than around it.
    expect(tile.querySelector(".ek-shell-logo-tile__actions")?.contains(actions[0] ?? null)).toBe(
      true,
    );
    expect(required("branding-logo-preview").parentElement).toBe(tile);
  });

  it("names a file it can't use inside the dialog, which stays open for another", async () => {
    const { platform } = await render("/settings/branding");
    await openUpload();

    await chooseFile(new File(["GIF89a"], "logo.gif", { type: "image/gif" }));

    expect(required("branding-upload-error").textContent).toBe(
      "The logo must be a PNG or SVG image.",
    );
    expect(query("branding-logo-error")).toBeNull();
    expect(writes(platform)).toEqual([]);

    platform.answerNext("PUT /api/v1/installation/settings/logo", {
      body: { code: "INSTALLATION_LOGO_INVALID", refusal: "INSTALLATION_LOGO_UNSAFE" },
      status: 400,
    });
    await chooseFile(png());
    expect(required("branding-upload-error").textContent).toContain("plain SVG");
    expect(query("branding-upload")).not.toBeNull();

    // Closing it clears what it said.
    await click("branding-upload-close");
    expect(query("branding-upload")).toBeNull();
    expect(query("branding-logo-error")).toBeNull();
  });

  it("uploads a file dropped in the dialog", async () => {
    const { platform } = await render("/settings/branding", { name: NAME });
    await openUpload();

    const dropped = await dropFile(png(), { on: "branding-upload-drop" });

    expect(dropped).toMatchObject({ dropEffect: "copy", highlighted: true, taken: true });
    expect(writes(platform)).toHaveLength(1);
    expect(query("branding-upload")).toBeNull();
    expect(required("branding-logo-saved").textContent).toBe("Saved");
  });

  it("uploads a logo dropped straight on the tile, which is highlighted while the file is held over it", async () => {
    const { platform } = await render("/settings/branding", {
      logo: true,
      name: NAME,
      sidebar: "both",
    });

    const dropped = await dropFile(png(64 + 1));

    expect(dropped).toMatchObject({
      dropEffect: "copy",
      highlighted: true,
      taken: true,
      words: "",
    });
    expect(writes(platform)).toEqual([
      expect.objectContaining({
        method: "PUT",
        path: "/api/v1/installation/settings/logo",
        search: "?revision=1",
      }),
    ]);
    expect(required("branding-logo-preview").getAttribute("src")).toBe(
      `${apiBaseUrl}${platform.logoPath()}`,
    );
    expect(required("branding-logo-tile").dataset.dragging).toBeUndefined();
  });

  it("checks a dropped file as it checks a chosen one, and says so beneath the tile", async () => {
    const { platform } = await render("/settings/branding");

    await dropFile(new File(["GIF89a"], "logo.gif", { type: "image/gif" }));

    expect(required("branding-logo-error").textContent).toBe(
      "The logo must be a PNG or SVG image.",
    );
    expect(query("branding-upload")).toBeNull();
    expect(writes(platform)).toEqual([]);
  });

  it("takes a drop from the browser but ignores it while a change is on its way", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    let release: () => void = () => undefined;
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      hold: new Promise<void>((resolve) => {
        release = resolve;
      }),
      status: 200,
    });
    await typeName("Grace Fellowship");
    await leaveName();
    expect(required("branding-logo-choose").getAttribute("aria-disabled")).toBe("true");

    const dropped = await dropFile(png());

    // Still taken from the browser, so it never opens the file in place of the Dashboard.
    expect(dropped).toMatchObject({ dropEffect: "none", highlighted: false, taken: true });
    expect(writes(platform)).toHaveLength(1);
    // Pressing the tile while it waits opens nothing either.
    await click("branding-logo-choose");
    expect(query("branding-upload")).toBeNull();

    await act(async () => {
      release();
      await settle();
    });
    expect(required("branding-logo-choose").getAttribute("aria-disabled")).toBeNull();
    await openUpload();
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
    // Focus lands on the empty tile, which takes the next logo.
    expect(document.activeElement).toBe(required("branding-logo-choose"));
    // "Logo" shows the name until there is a logo again.
    expect(sidebarCard()).toEqual({ name: NAME });
    for (const stub of Object.values(native)) {
      expect(stub).not.toHaveBeenCalled();
    }
  });

  it("says the outcome isn't known when the answer is lost, and re-reads before another change", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "logo" });
    platform.answerNext("PUT /api/v1/installation/settings/logo", {
      afterChange: true,
      status: 504,
    });
    await openUpload();

    await chooseFile(png());

    expect(query("branding-upload")).toBeNull();
    expect(required("branding-action-uncertain").textContent).toContain("may have been made");
    expect(required("branding-outcome").textContent).toContain(
      "It isn't known whether the logo was saved",
    );
    // Read again: the page now shows the logo the server did save.
    const logo = `${apiBaseUrl}${platform.logoPath()}`;
    expect(required("branding-logo-preview").getAttribute("src")).toBe(logo);
    expect(sidebarCard()).toEqual({ logo });
  });
});

describe("Settings → Navigation: what the top of the sidebar shows (ADR 0134)", () => {
  for (const choice of SIDEBAR_CHOICES) {
    it(`saves the sidebar choice "${choice}" as it is picked, and the sidebar follows it at once`, async () => {
      const start = choice === "name" ? "hidden" : "name";
      const { platform } = await render("/settings/navigation", {
        logo: true,
        name: NAME,
        sidebar: start,
      });
      // No Save button: picking is the change (issue #296).
      expect(buttonsIn("sidebar-choice-section")).toEqual([]);

      await chooseSidebar(choice);

      expect(writes(platform)).toEqual([
        expect.objectContaining({
          body: { revision: 0, sidebar: choice },
          method: "PUT",
          path: "/api/v1/installation/settings/sidebar",
        }),
      ]);
      expect(required("sidebar-choice-saved").textContent).toBe("Saved");
      expect(query("sidebar-choice-undo")).not.toBeNull();
      expect(
        (required(`sidebar-choice-${choice}`).querySelector("input") as HTMLInputElement).checked,
      ).toBe(true);
      const logo = `${apiBaseUrl}${platform.logoPath()}`;
      // With only the Logo, Icon shows it in the Icon's place.
      expect(sidebarCard()).toEqual(
        choice === "name"
          ? { name: NAME }
          : choice === "logo" || choice === "compact-logo"
            ? { logo }
            : choice === "both"
              ? { logo, name: NAME }
              : undefined,
      );
      if (choice === "hidden") {
        // The whole identity row and its space are gone; the toggle moves above the account.
        expect(required("host-sidebar").querySelector(".ek-shell-sidebar__top")).toBeNull();
        expect(required("sidebar-toggle-row").contains(required("sidebar-toggle"))).toBe(true);
      }
    });
  }

  it("reads the settings again when the sidebar choice changed elsewhere first", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME });
    platform.changeElsewhere({ sidebar: "hidden" });

    await chooseSidebar("both");

    expect(required("sidebar-choice-failure").textContent).toContain("Someone changed this");
    expect(
      (required("sidebar-choice-hidden").querySelector("input") as HTMLInputElement).checked,
    ).toBe(true);
    expect(sidebarCard()).toBeUndefined();
  });

  it("is the owner's alone: anyone else sees only the groups", async () => {
    const { platform } = await render(
      "/settings/navigation",
      { name: NAME },
      { sections: ["navigation"] },
    );

    expect(required("settings-navigation-page")).not.toBeNull();
    expect(query("sidebar-choice-section")).toBeNull();
    expect(platform.calls.filter((call) => call.path.endsWith("/settings"))).toHaveLength(0);
  });

  it("isn't on Branding any more", async () => {
    await render("/settings/branding", { logo: true, name: NAME });

    expect(query("sidebar-choice")).toBeNull();
    expect(required("settings-section-branding").textContent).not.toMatch(/sidebar/iu);
  });
});

describe("Settings → Navigation saves the sidebar choice as it is picked (issue #296)", () => {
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
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
    await chooseSidebar("hidden");
    expect(sidebarCard()).toBeUndefined();

    await click("sidebar-choice-undo");

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "hidden" },
      { revision: 1, sidebar: "name" },
    ]);
    expect(platform.state().sidebar).toBe("name");
    expect(sidebarChecked()).toBe("name");
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(required("sidebar-choice-saved").textContent).toBe("Saved");
    expect(document.activeElement).toBe(required("sidebar-choice-name").querySelector("input"));
  });

  it("sends only the newest pick after the one on its way, so the arrow keys don't send one each", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      hold: answer.promise,
      status: 200,
    });

    await chooseSidebar("logo");
    // The choice stays usable while its save is on its way.
    expect(sidebarChoiceOffered()).toBe(true);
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
    expect(required("sidebar-choice-saved").textContent).toBe("Saved");

    // Undo goes back to what was stored before the picks, not to a choice passed on the way.
    await click("sidebar-choice-undo");
    expect(platform.state().sidebar).toBe("name");
  });

  it("picking the stored choice again while one is on its way puts it back, and says Saved", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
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
    expect(required("sidebar-choice-saved").textContent).toBe("Saved");
    // Nothing to undo: it is as it was.
    expect(query("sidebar-choice-undo")).toBeNull();
  });

  it("leaving straight after a pick still saves it, and the newest pick after it", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      hold: answer.promise,
      status: 200,
    });
    await chooseSidebar("logo");
    await chooseSidebar("hidden");

    await click("select-overview");
    expect(query("settings-navigation-page")).toBeNull();
    await answer.release();

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "logo" },
      { revision: 1, sidebar: "hidden" },
    ]);
    expect(platform.state().sidebar).toBe("hidden");
    expect(sidebarCard()).toBeUndefined();
  });

  it("a refusal keeps the pick on screen with Retry, and Retry saves it", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      body: { code: "INVALID_REQUEST" },
      status: 400,
    });

    await chooseSidebar("hidden");

    expect(required("sidebar-choice-failed").textContent).toContain("nothing changed");
    expect(sidebarChecked()).toBe("hidden");
    expect(platform.state().sidebar).toBe("name");
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(query("sidebar-choice-saved")).toBeNull();
    // Named beside the choice, not at the top of the page.
    expect(query("sidebar-choice-outcome")).toBeNull();

    await click("sidebar-choice-retry");

    expect(sidebarWrites(platform)).toEqual([
      { revision: 0, sidebar: "hidden" },
      { revision: 0, sidebar: "hidden" },
    ]);
    expect(platform.state().sidebar).toBe("hidden");
    expect(query("sidebar-choice-failed")).toBeNull();
    expect(required("sidebar-choice-saved").textContent).toBe("Saved");
    expect(sidebarCard()).toBeUndefined();
    expect(document.activeElement).toBe(required("sidebar-choice-hidden").querySelector("input"));
  });

  it("a refusal of one pick still sends the newer pick made meanwhile, after leaving too", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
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
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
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
    expect(query("sidebar-choice-failed")).toBeNull();
    expect(query("sidebar-choice-saved")).toBeNull();
  });

  it("after a refusal, picking the stored choice again clears it without a request", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      body: { code: "INVALID_REQUEST" },
      status: 400,
    });
    await chooseSidebar("hidden");
    expect(query("sidebar-choice-failed")).not.toBeNull();

    await chooseSidebar("name");

    expect(writes(platform)).toHaveLength(1);
    expect(query("sidebar-choice-failed")).toBeNull();
    expect(query("sidebar-choice-saved")).toBeNull();
    expect(sidebarChecked()).toBe("name");
  });

  it("a lost answer hides the choice, says so at the top, and shows what the read finds", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
    const read = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      afterChange: true,
      reject: true,
      status: 0,
    });
    platform.answerNext("GET /api/v1/installation/settings", { hold: read.promise, status: 200 });

    await chooseSidebar("both");

    // No change is offered until the settings are read again.
    expect(query("sidebar-choice")).toBeNull();

    await read.release();

    expect(required("sidebar-choice-outcome").textContent).toContain(
      "It isn't known whether the sidebar choice was saved",
    );
    expect(sidebarChecked()).toBe("both");
    expect(query("sidebar-choice-saved")).toBeNull();
    expect(query("sidebar-choice-failed")).toBeNull();
    expect(writes(platform)).toHaveLength(1);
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
    "remove-compact-logo": [],
    "remove-logo": [],
    sidebar: [[400, "INSTALLATION_SIDEBAR_INVALID"]],
    upload: [
      [400, "INSTALLATION_LOGO_INVALID"],
      [415, "INSTALLATION_LOGO_INVALID"],
    ],
    "upload-compact-logo": [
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
  const ACTIONS: readonly IdentityAction[] = [
    "name",
    "sidebar",
    "upload",
    "remove-logo",
    "upload-compact-logo",
    "remove-compact-logo",
  ];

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
    const { platform } = await render("/settings/branding");
    // A refusal this shell has no record of, after the server had saved the name.
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      afterChange: true,
      body: { code: "INSTALLATION_NAME_SOMETHING_NEW" },
      status: 400,
    });

    await typeName(NAME);
    await leaveName();

    expect(required("branding-action-uncertain").textContent).toContain("may have been made");
    expect(query("branding-action-failure")).toBeNull();
    // Read again: the page and the sidebar show the name the server did save.
    expect(
      platform.calls.filter((call) => call.path === "/api/v1/installation/settings"),
    ).toHaveLength(2);
    expect((required("branding-name") as HTMLInputElement).value).toBe(NAME);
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

  it("a name answered after the sidebar choice was saved can't put back the old choice", async () => {
    const { history, platform, titles } = await render("/settings/branding", {
      name: NAME,
      sidebar: "name",
    });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      deliver: answer.promise,
      status: 200,
    });
    await typeName("Grace Fellowship");
    await leaveName();
    expect(required("branding-name-saving").textContent).toBe("Saving…");

    // The sidebar choice is saved on Navigation while the name's answer is on its way.
    await openNavigation(history);
    await chooseSidebar("hidden");
    expect(sidebarCard()).toBeUndefined();

    // The name's answer arrives now, carrying the sidebar choice from before.
    await answer.release();

    expect(sidebarCard()).toBeUndefined();
    expect(titles.at(-1)).toBe("Navigation settings · Grace Fellowship");
    expect(sidebarChecked()).toBe("hidden");
    expect(platform.state()).toMatchObject({ name: "Grace Fellowship", sidebar: "hidden" });
  });

  it("a sidebar choice answered after the name was saved can't put back the old name", async () => {
    const { history, platform, titles } = await render("/settings/navigation", {
      name: NAME,
      sidebar: "name",
    });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      deliver: answer.promise,
      status: 200,
    });
    await chooseSidebar("hidden");
    expect(required("sidebar-choice-saving").textContent).toBe("Saving…");

    await openBranding(history);
    await typeName("Grace Fellowship");
    await leaveName();
    expect(titles.at(-1)).toBe("Branding settings · Grace Fellowship");

    // The choice's answer arrives now, carrying the name from before.
    await answer.release();

    expect(titles.at(-1)).toBe("Branding settings · Grace Fellowship");
    expect((required("branding-name") as HTMLInputElement).value).toBe("Grace Fellowship");
    expect(sidebarCard()).toBeUndefined();
    expect(platform.state()).toMatchObject({ name: "Grace Fellowship", sidebar: "hidden" });
  });

  /** The name the picture on Navigation shows. */
  function previewName(): string | undefined {
    return (
      required("sidebar-choice-preview").querySelector(".ek-shell-brand__name")?.textContent ??
      undefined
    );
  }

  function settingsReads(platform: InstallationPlatform): number {
    return platform.calls.filter(
      (call) => call.method === "GET" && call.path === "/api/v1/installation/settings",
    ).length;
  }

  it("a name made after Navigation read the settings shows in its picture and the sidebar, with no other read", async () => {
    const { history, platform, titles } = await render("/settings/branding", {
      name: NAME,
      sidebar: "name",
    });
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      hold: commit.promise,
      status: 200,
    });
    await typeName("Grace Fellowship");
    await leaveName();
    expect(required("branding-name-saving").textContent).toBe("Saving…");

    // Navigation opens before the name is changed: its own read has the old name.
    await openNavigation(history);
    expect(platform.state()).toMatchObject({ name: NAME });
    expect(sidebarChecked()).toBe("name");
    expect(previewName()).toBe(NAME);
    expect(sidebarCard()).toEqual({ name: NAME });
    const reads = settingsReads(platform);

    // The name is changed now, and its answer reaches the Branding page's hook, which is gone.
    await commit.release();

    expect(platform.state()).toMatchObject({ name: "Grace Fellowship" });
    expect(previewName()).toBe("Grace Fellowship");
    expect(sidebarCard()).toEqual({ name: "Grace Fellowship" });
    expect(titles.at(-1)).toBe("Navigation settings · Grace Fellowship");
    expect(sidebarChecked()).toBe("name");
    expect(writes(platform)).toHaveLength(1);
    expect(settingsReads(platform)).toBe(reads);
  });

  it("a sidebar choice made after Navigation was opened again shows there, with no other read", async () => {
    const { history, platform } = await render("/settings/navigation", {
      name: NAME,
      sidebar: "name",
    });
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      hold: commit.promise,
      status: 200,
    });
    await chooseSidebar("hidden");
    expect(required("sidebar-choice-saving").textContent).toBe("Saving…");

    // Navigation opens again before the choice is made: its new read has the old choice.
    await openBranding(history);
    await openNavigation(history);
    expect(platform.state()).toMatchObject({ sidebar: "name" });
    expect(sidebarChecked()).toBe("name");
    expect(previewName()).toBe(NAME);
    expect(sidebarCard()).toEqual({ name: NAME });
    const reads = settingsReads(platform);

    await commit.release();

    expect(platform.state()).toMatchObject({ sidebar: "hidden" });
    expect(sidebarChecked()).toBe("hidden");
    expect(query("sidebar-choice-preview")?.querySelector(".ek-shell-brand")).toBeNull();
    expect(sidebarCard()).toBeUndefined();
    expect(writes(platform)).toHaveLength(1);
    expect(settingsReads(platform)).toBe(reads);
  });

  it("still shows a name answered after leaving, when nothing newer has been seen", async () => {
    const { platform, titles } = await render("/settings/branding", {
      name: NAME,
      sidebar: "name",
    });
    const answer = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      deliver: answer.promise,
      status: 200,
    });
    await typeName("Grace Fellowship");
    await leaveName();

    await click("select-overview");
    expect(query("settings-section-branding")).toBeNull();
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
  it("says what the church's name and logo are, on Branding's card, from one read", async () => {
    const { platform } = await render("/settings", { logo: true, name: NAME, sidebar: "both" });

    expect(required("settings-summary-branding-status").textContent).toBe(`${NAME} · Logo added`);
    expect(query("settings-summary-general")).toBeNull();
    expect(platform.calls.filter((call) => call.path.endsWith("/settings"))).toHaveLength(1);
  });

  it("counts an Icon alone as a logo added (ADR 0133)", async () => {
    await render("/settings", { compactLogo: true, name: NAME, sidebar: "both" });

    expect(required("settings-summary-branding-status").textContent).toBe(`${NAME} · Logo added`);
  });

  it("doesn't read them for someone who can't open them", async () => {
    const { platform } = await render("/settings", { name: NAME }, { sections: ["displays"] });

    expect(query("settings-summary-branding")).toBeNull();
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

  function settingsReads(platform: InstallationPlatform): number {
    return platform.calls.filter((call) => call.path === "/api/v1/installation/settings").length;
  }

  /**
   * Saves a name that the server makes only once `commit` is released, and whose answer is then
   * lost; leaves Branding while it is on its way, and opens it again, which reads the settings as
   * they were before the name was made.
   */
  async function saveNameLeaveAndReturn(platform: InstallationPlatform) {
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      afterChange: true,
      hold: commit.promise,
      reject: true,
      status: 0,
    });
    await typeName(NAME);
    await leaveName();
    expect(required("branding-name-saving").textContent).toBe("Saving…");

    await click("select-settings-system");
    await click("select-settings-branding");
    expect((required("branding-name") as HTMLInputElement).value).toBe("");
    expect(query("branding-logo-choose")).not.toBeNull();
    expect(sidebarCard()).toEqual(STAND_IN);
    return commit;
  }

  it("the name: Branding, opened again, offers no change until a new read, and then shows it, as the shell does", async () => {
    const { platform, titles } = await render("/settings/branding", { sidebar: "name" });
    const commit = await saveNameLeaveAndReturn(platform);
    const read = later();
    platform.answerNext("GET /api/v1/installation/settings", { hold: read.promise, status: 200 });

    await commit.release();

    expect(platform.state().name).toBe(NAME);
    // The outcome isn't known: Branding hides every control until the settings are read again.
    expect(query("branding-name-form")).toBeNull();
    expect(query("branding-logo-choose")).toBeNull();
    expect(buttonsIn("settings-section-branding")).toEqual([]);
    // This Branding didn't make the change, and says nothing about it.
    expect(query("branding-action-uncertain")).toBeNull();

    await read.release();

    expect((required("branding-name") as HTMLInputElement).value).toBe(NAME);
    expect(query("branding-logo-choose")).not.toBeNull();
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(titles.at(-1)).toBe(`Branding settings · ${NAME}`);
    // Branding's two reads, and the one after the lost answer.
    expect(settingsReads(platform)).toBe(3);
    expect(writes(platform)).toHaveLength(1);
  });

  it("the name: when that read fails, Branding offers only Retry, which shows the name", async () => {
    const { platform, titles } = await render("/settings/branding", { sidebar: "name" });
    const commit = await saveNameLeaveAndReturn(platform);
    platform.answerNext("GET /api/v1/installation/settings", {
      body: { code: "INSTALLATION_READ_FAILED" },
      status: 503,
    });

    await commit.release();

    expect(required("settings-section-branding").textContent).toContain(
      "Branding could not be loaded",
    );
    expect(buttonsIn("settings-section-branding")).toEqual(["Retry"]);
    expect(sidebarCard()).toEqual(STAND_IN);

    await click("branding-retry");

    expect((required("branding-name") as HTMLInputElement).value).toBe(NAME);
    expect(query("branding-logo-choose")).not.toBeNull();
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(titles.at(-1)).toBe(`Branding settings · ${NAME}`);
  });

  it("the sidebar choice: Navigation, opened again, offers no change until a new read, and the shell then hides the card", async () => {
    const { platform } = await render("/settings/navigation", { name: NAME, sidebar: "name" });
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/sidebar", {
      afterChange: true,
      hold: commit.promise,
      reject: true,
      status: 0,
    });
    await chooseSidebar("hidden");
    expect(required("sidebar-choice-saving").textContent).toBe("Saving…");

    await click("select-settings-system");
    await click("select-settings-navigation");
    expect(sidebarChecked()).toBe("name");
    expect(sidebarCard()).toEqual({ name: NAME });
    const read = later();
    platform.answerNext("GET /api/v1/installation/settings", { hold: read.promise, status: 200 });

    await commit.release();

    expect(platform.state().sidebar).toBe("hidden");
    expect(query("sidebar-choice")).toBeNull();
    expect(buttonsIn("sidebar-choice-section")).toEqual([]);
    // This Navigation didn't make the change, and says nothing about it.
    expect(query("sidebar-choice-uncertain")).toBeNull();

    await read.release();

    expect(sidebarChecked()).toBe("hidden");
    expect(sidebarChoiceOffered()).toBe(true);
    expect(sidebarCard()).toBeUndefined();
    expect(query("shell-brand")).toBeNull();
  });

  it("the shell still reads for it once the owner has left Settings, and the sidebar shows the name", async () => {
    const { platform, titles } = await render("/settings/branding", { sidebar: "name" });
    const commit = later();
    platform.answerNext("PUT /api/v1/installation/settings/name", {
      afterChange: true,
      hold: commit.promise,
      reject: true,
      status: 0,
    });
    await typeName(NAME);
    await leaveName();
    await click("select-overview");
    expect(sidebarCard()).toEqual(STAND_IN);

    await commit.release();

    expect(sidebarCard()).toEqual({ name: NAME });
    expect(titles.at(-1)).toMatch(new RegExp(` · ${NAME}$`, "u"));
    expect(settingsReads(platform)).toBe(2);
  });

  it("a page opened after that read failed reads again before it offers a change", async () => {
    const { history, platform } = await render("/settings/branding", { sidebar: "name" });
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
    await leaveName();
    await click("select-overview");

    await commit.release();
    expect(sidebarCard()).toEqual(STAND_IN);

    await act(async () => {
      history.push("/settings/branding");
      await settle();
    });

    expect((required("branding-name") as HTMLInputElement).value).toBe(NAME);
    expect(query("branding-logo-choose")).not.toBeNull();
    expect(sidebarCard()).toEqual({ name: NAME });
  });
});

describe("Settings → Navigation draws the sidebar choice as the sidebar would show it", () => {
  /** What the picture shows: its card's kind, name and logo, read from the same card the sidebar
   * uses, and its rows. */
  function preview() {
    const frame = required("sidebar-choice-preview").querySelector(".ek-shell-sidebar-preview");
    if (frame === null) {
      throw new Error("no preview");
    }
    const brand = frame.querySelector(".ek-shell-brand");
    return {
      brand: brand?.getAttribute("data-brand") ?? undefined,
      logo: brand?.querySelector("img")?.getAttribute("src") ?? undefined,
      name: brand?.querySelector(".ek-shell-brand__name")?.textContent ?? undefined,
      // Without a card, the card's row holds nothing at all, so it isn't drawn (`:empty`): no
      // room kept for a card.
      cardRow:
        (frame.querySelector(".ek-shell-sidebar-preview__brand")?.childNodes.length ?? 0) > 0,
      rows: [...frame.querySelectorAll(".ek-shell-sidebar-preview__item")].map(
        (row) => row.textContent,
      ),
    };
  }

  /** How many times the picture draws the product's icon. */
  function productIcons(): number {
    return required("sidebar-choice-preview").querySelectorAll(".ek-shell-product-icon").length;
  }

  function note(): string | undefined {
    return query("sidebar-choice-note")?.textContent ?? undefined;
  }

  it("shows the choice picked, with the church's own name and logo, and Hidden leaves the card out", async () => {
    const { platform } = await render("/settings/navigation", {
      logo: true,
      name: NAME,
      sidebar: "name",
    });
    const logo = `${apiBaseUrl}${platform.logoPath()}`;

    const shown = { cardRow: true, rows: ["Overview"] };
    expect(preview()).toEqual({ brand: "name", logo: undefined, name: NAME, ...shown });
    // The real sidebar is still the only card a test (or anyone) finds by its own name.
    expect(container.querySelectorAll('[data-testid="shell-brand"]')).toHaveLength(1);
    await chooseSidebar("logo");
    expect(preview()).toEqual({ brand: "logo", logo, name: undefined, ...shown });
    expect(note()).toBeUndefined();
    // With only the Logo, Icon shows it, and says the Icon isn't there.
    await chooseSidebar("compact-logo");
    expect(preview()).toEqual({ brand: "logo", logo, name: undefined, ...shown });
    expect(note()).toBe("No icon yet");
    await chooseSidebar("both");
    expect(preview()).toEqual({ brand: "both", logo, name: NAME, ...shown });
    expect(note()).toBe("No icon yet");
    await chooseSidebar("hidden");
    expect(preview()).toEqual({
      brand: undefined,
      cardRow: false,
      logo: undefined,
      name: undefined,
      rows: ["Overview"],
    });
    expect(note()).toBeUndefined();
    expect(sidebarCard()).toBeUndefined();
  });

  it("shows what really stands in without a logo, and says what is missing", async () => {
    await render("/settings/navigation", { name: NAME, sidebar: "both" });

    // Name and icon shows the product's icon beside the church's name, as the sidebar does (ADR
    // 0144). Each logo choice falls back to the name (ADR 0133).
    expect(preview()).toMatchObject({ brand: "both", logo: undefined, name: NAME });
    expect(productIcons()).toBe(1);
    expect(note()).toBe("No icon yet");
    expect(required("sidebar-choice").getAttribute("aria-describedby")).toBe(
      required("sidebar-choice-note").id,
    );
    await chooseSidebar("logo");
    expect(preview()).toMatchObject({ brand: "name", logo: undefined, name: NAME });
    expect(note()).toBe("No logo yet");
    expect(productIcons()).toBe(0);
    await chooseSidebar("compact-logo");
    expect(preview()).toMatchObject({ brand: "name", logo: undefined, name: NAME });
    expect(note()).toBe("No icon yet");
    expect(productIcons()).toBe(0);
    expect(required("sidebar-choice-preview").querySelectorAll("img")).toHaveLength(0);
    await chooseSidebar("name");
    expect(note()).toBeUndefined();
    expect(required("sidebar-choice").getAttribute("aria-describedby")).toBeNull();
  });

  it("shows the product's name and icon while there is no name or logo, and still says so (ADR 0144)", async () => {
    await render("/settings/navigation", { name: null, sidebar: "both" });

    expect(preview()).toMatchObject({ brand: "both", logo: undefined, name: "Ekklesia" });
    expect(productIcons()).toBe(1);
    expect(note()).toBe("No name or icon yet");
    await chooseSidebar("compact-logo");
    expect(preview()).toMatchObject({ brand: "logo", logo: undefined, name: undefined });
    expect(productIcons()).toBe(1);
    expect(note()).toBe("No icon yet");
    await chooseSidebar("name");
    expect(preview()).toMatchObject({ brand: "name", logo: undefined, name: "Ekklesia" });
    expect(productIcons()).toBe(0);
    expect(note()).toBe("No name yet");
    await chooseSidebar("hidden");
    expect(preview().cardRow).toBe(false);
    expect(productIcons()).toBe(0);
  });

  it("lists the installation's first two running modules beneath Overview, in the sidebar's order", async () => {
    const module = (id: string, name: string, state = "running") => ({
      icon: null,
      id,
      name,
      pages: [],
      state,
    });
    await render(
      "/settings/navigation",
      { name: NAME, sidebar: "name" },
      {
        layout: {
          groups: [
            {
              icon: null,
              id: "worship",
              label: "Worship",
              modules: [module("signage", "Signage")],
            },
          ],
          // A module that is turned off isn't in the sidebar, so it isn't in the picture either.
          ungrouped: [module("people", "People", "disabled"), module("calendar", "Calendar")],
        },
      },
    );

    expect(preview().rows).toEqual(["Overview", "Signage", "Calendar"]);
  });

  it("is one radio group of pills, with the pick marked by more than colour, and no word for the sidebar in them", async () => {
    await render("/settings/navigation", { logo: true, name: NAME, sidebar: "logo" });

    const group = required("sidebar-choice");
    expect(group.tagName).toBe("FIELDSET");
    expect(group.querySelector("legend")?.textContent).toBe("What the sidebar shows");
    const radios = [...group.querySelectorAll<HTMLInputElement>("input")];
    expect(radios.map((radio) => [radio.type, radio.name, radio.value])).toEqual(
      SIDEBAR_CHOICES.map((choice) => ["radio", "sidebar-choice", choice]),
    );
    expect([...group.querySelectorAll("label")].map((label) => label.textContent)).toEqual([
      "Name",
      "Logo",
      "Icon",
      "Name and icon",
      "Hidden",
    ]);
    // The picture shows the choice; it is not more to read out.
    expect(required("sidebar-choice-preview").getAttribute("aria-hidden")).toBe("true");
    for (const choice of SIDEBAR_CHOICES) {
      const pill = required(`sidebar-choice-${choice}`);
      expect(pill.getAttribute("data-checked")).toBe(choice === "logo" ? "true" : null);
      // The picked pill carries a check before its name, so the pick isn't told by colour alone.
      expect(pill.querySelectorAll("svg")).toHaveLength(choice === "logo" ? 1 : 0);
    }
    expect(sidebarChecked()).toBe("logo");

    await chooseSidebar("hidden");

    expect(sidebarChecked()).toBe("hidden");
    expect(
      SIDEBAR_CHOICES.filter(
        (choice) => required(`sidebar-choice-${choice}`).querySelector("svg") !== null,
      ),
    ).toEqual(["hidden"]);
    // No note about sign-in: the choice is the sidebar's, and the page says nothing more.
    expect(required("settings-navigation-page").textContent).not.toMatch(/sign-in/iu);
  });

  it("comes first on Navigation, above the groups", async () => {
    await render("/settings/navigation", { name: NAME, sidebar: "name" });

    const page = required("settings-navigation-page");
    const headings = [...page.querySelectorAll("h1, h2")].map((heading) => [
      heading.tagName,
      heading.textContent,
    ]);
    expect(headings[0]).toEqual(["H1", "Navigation"]);
    expect(headings[1]).toEqual(["H2", "Groups"]);
    const section = required("sidebar-choice-section");
    const groups = page.querySelector(".ek-shell-arrange-heading");
    expect(
      groups !== null &&
        (section.compareDocumentPosition(groups) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    ).toBe(true);
    expect(groups?.contains(required("group-new"))).toBe(true);
  });
});

describe("Settings → Branding: the name heads the page, the logos follow", () => {
  it("puts the name in a panel with no heading, and the two logos in their own", async () => {
    await render("/settings/branding", { name: NAME, sidebar: "name" });

    // A form-width page: its title starts where every Settings page's does, its fields stop short.
    const page = required("settings-section-branding");
    expect(page.dataset.pageWidth).toBe("form");
    const headings = [...page.querySelectorAll("h1, h2")].map((heading) => [
      heading.tagName,
      heading.textContent,
    ]);
    expect(headings).toEqual([
      ["H1", "Branding"],
      ["H2", "Logos"],
    ]);
    // No sentence under the title: the two panels say what the page is.
    expect(page.querySelector(".ek-page-header__description")).toBeNull();
    const panels = [...page.querySelectorAll(".ek-panel")];
    expect(panels).toHaveLength(2);
    expect(panels[0]?.contains(required("branding-name"))).toBe(true);
    expect(panels[0]?.querySelector("h2")).toBeNull();
    expect(panels[1]?.contains(required("branding-logo"))).toBe(true);
    expect(panels[1]?.contains(required("branding-compact-logo"))).toBe(true);
    // The Logo first, then the Icon, each named beneath its tile, and nothing else spelled out.
    expect(
      [...required("branding-logos").querySelectorAll(".ek-shell-logo-slot")].map((slot) =>
        slot.getAttribute("data-testid"),
      ),
    ).toEqual(["branding-logo", "branding-compact-logo"]);
    expect(
      [...required("branding-logos").querySelectorAll(".ek-shell-logo-slot__label")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["Logo", "Icon"]);
    expect(required("branding-compact-logo-tile").dataset.shape).toBe("compact");
    expect(required("branding-logo-tile").dataset.shape).toBe("full");
    // The name's field still has its name, for assistive technology.
    expect(
      panels[0]?.querySelector(`label[for="${required("branding-name").id}"]`)?.textContent,
    ).toBe("Church name");
  });

  it("gives the name and each logo a status line of their own", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "name" });
    const nameLine = () => required("branding-name-status");
    const logoLine = () => required("branding-logo-status");

    await typeName("Grace Community Church");
    await enterName();

    expect(nameLine().textContent).toContain("Saved");
    expect(logoLine().textContent).toBe("");

    await chooseFile(png());

    expect(writes(platform).map((call) => call.path)).toEqual([
      "/api/v1/installation/settings/name",
      "/api/v1/installation/settings/logo",
    ]);
    expect(logoLine().contains(required("branding-logo-saved"))).toBe(true);
    // The name's news stays with the name, Undo included.
    expect(nameLine().contains(required("branding-name-saved"))).toBe(true);
    expect(query("branding-name-undo")).not.toBeNull();

    // The Icon's news is beneath the Icon, and the Logo's goes once the Icon changes.
    await chooseFile(png(), "branding-compact-logo");
    expect(
      required("branding-compact-logo-status").contains(required("branding-compact-logo-saved")),
    ).toBe(true);
    expect(required("branding-compact-logo-saved").textContent).toBe("Saved");
    expect(logoLine().textContent).toBe("");
  });
});

describe("Settings → Branding: the Icon beside the Logo (ADR 0133)", () => {
  it("uploads the Icon through its own dialog, against its own revision, and the sidebar and picture use it at once", async () => {
    const { history, platform } = await render("/settings/branding", {
      logo: true,
      name: NAME,
      sidebar: "both",
    });
    const full = `${apiBaseUrl}${platform.logoPath()}`;
    // With only the Logo, Name and icon shows it beside the name, as before.
    expect(sidebarCard()).toEqual({ logo: full, name: NAME });
    expect(query("branding-compact-logo-preview")).toBeNull();
    // An empty tile is the upload icon alone, named for what it does.
    expect(required("branding-compact-logo-tile").textContent).toBe("Upload icon");

    await openUpload("branding-compact-logo");
    expect(required("branding-upload").querySelector("h2")?.textContent).toBe("Upload icon");
    const picker = vi.spyOn(required("branding-compact-logo-file") as HTMLInputElement, "click");
    await click("branding-upload-choose");
    expect(picker).toHaveBeenCalledTimes(1);
    await chooseFile(png(), "branding-compact-logo");

    expect(writes(platform)).toEqual([
      expect.objectContaining({
        contentType: "image/png",
        method: "PUT",
        path: "/api/v1/installation/settings/compact-logo",
        search: "?revision=0",
      }),
    ]);
    expect(query("branding-upload")).toBeNull();
    const compact = `${apiBaseUrl}${platform.compactLogoPath()}`;
    expect(required("branding-compact-logo-preview").getAttribute("src")).toBe(compact);
    expect(required("branding-compact-logo-preview").getAttribute("alt")).toBe(
      "Your church's icon",
    );
    expect(document.activeElement).toBe(required("branding-compact-logo-choose"));
    // The Logo is untouched, and still in its own tile.
    expect(required("branding-logo-preview").getAttribute("src")).toBe(full);
    expect(platform.state().logoRevision).toBe(1);
    // Name and icon now shows the Icon, in the sidebar and in Navigation's picture.
    expect(sidebarCard()).toEqual({ logo: compact, name: NAME });
    await openNavigation(history);
    expect(required("sidebar-choice-preview").querySelector("img")?.getAttribute("src")).toBe(
      compact,
    );
    expect(query("sidebar-choice-note")).toBeNull();
  });

  it("puts its own round upload and remove buttons over the Icon, named but never spelled out", async () => {
    await render("/settings/branding", { compactLogo: true, logo: true, name: NAME });

    const tile = required("branding-compact-logo-tile");
    expect(
      [...tile.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Upload icon", "Remove icon"]);
    expect(tile.textContent).toBe("");
    expect(required("settings-section-branding").textContent).not.toMatch(
      /replace|compact|full logo|PNG|SVG|256 KB/iu,
    );
  });

  it("shows the product's icon in the Icon's tile until there is a logo, with nothing to remove (ADR 0144)", async () => {
    const { platform } = await render("/settings/branding", { sidebar: "both" });
    const tile = required("branding-compact-logo-tile");
    const buttons = () =>
      [...tile.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));

    // The name's field shows what stands in for the name, as a placeholder: nothing is stored.
    const name = required("branding-name") as HTMLInputElement;
    expect(name.value).toBe("");
    expect(name.placeholder).toBe("Ekklesia");
    expect(query("branding-compact-logo-product-icon")).not.toBeNull();
    expect(buttons()).toEqual(["Upload icon"]);
    // The Logo has no stand-in: its tile is the upload button alone.
    expect(query("branding-logo-product-icon")).toBeNull();
    expect(required("branding-logo-tile").textContent).toBe("Upload logo");
    expect(sidebarCard()).toEqual(STAND_IN);
    expect(query("shell-brand-product-icon")).not.toBeNull();

    // The church's name takes over from the product's; the icon still stands in for its own.
    await typeName(NAME);
    await leaveName();
    expect(sidebarCard()).toEqual({ name: NAME });
    expect(query("shell-brand-product-icon")).not.toBeNull();
    expect(query("branding-compact-logo-product-icon")).not.toBeNull();

    // The church's own icon replaces it everywhere at once.
    await chooseFile(png(), "branding-compact-logo");
    expect(sidebarCard()).toEqual({
      logo: `${apiBaseUrl}${platform.compactLogoPath()}`,
      name: NAME,
    });
    expect(container.querySelector(".ek-shell-product-icon")).toBeNull();
    expect(buttons()).toEqual(["Upload icon", "Remove icon"]);
  });

  it("leaves the Icon's tile empty while there is a Logo, which stands in for it", async () => {
    await render("/settings/branding", { logo: true, sidebar: "both" });

    expect(required("branding-compact-logo-tile").textContent).toBe("Upload icon");
    expect(container.querySelector(".ek-shell-product-icon")).toBeNull();
    // A church with a logo and no name isn't given the product's.
    expect((required("branding-name") as HTMLInputElement).placeholder).toBe("Your church's name");
  });

  it("takes an Icon dropped on its own tile, and checks it as it checks a chosen one", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "both" });

    const refused = await dropFile(new File(["GIF89a"], "logo.gif", { type: "image/gif" }), {
      on: "branding-compact-logo-tile",
    });
    expect(refused).toMatchObject({ highlighted: true, taken: true });
    expect(required("branding-compact-logo-error").textContent).toBe(
      "The logo must be a PNG or SVG image.",
    );
    expect(query("branding-logo-error")).toBeNull();
    expect(writes(platform)).toEqual([]);

    await dropFile(png(), { on: "branding-compact-logo-tile" });
    expect(writes(platform)).toEqual([
      expect.objectContaining({
        method: "PUT",
        path: "/api/v1/installation/settings/compact-logo",
      }),
    ]);
    expect(query("branding-compact-logo-error")).toBeNull();
    expect(required("branding-compact-logo-saved").textContent).toBe("Saved");
  });

  it("names the server's refusal of an Icon in its dialog, and changes nothing", async () => {
    const { platform } = await render("/settings/branding", { name: NAME });
    platform.answerNext("PUT /api/v1/installation/settings/compact-logo", {
      body: { code: "INSTALLATION_LOGO_INVALID", refusal: "INSTALLATION_LOGO_UNSAFE" },
      status: 400,
    });
    await openUpload("branding-compact-logo");

    await chooseFile(png(), "branding-compact-logo");

    expect(required("branding-upload-error").textContent).toBe(
      "This SVG can't be used as a logo. Save it again as a plain SVG, or use a PNG.",
    );
    expect(query("branding-action-failure")).toBeNull();
    expect(platform.state().compactLogoDigest).toBeNull();
    // The Logo's dialog says nothing about the Icon's file.
    await click("branding-upload-close");
    await openUpload();
    expect(query("branding-upload-error")).toBeNull();
  });

  it("removes the Icon after a confirmation that says the Logo takes its place", async () => {
    const { platform } = await render("/settings/branding", {
      compactLogo: true,
      logo: true,
      name: NAME,
      sidebar: "both",
    });
    const full = `${apiBaseUrl}${platform.logoPath()}`;
    expect(sidebarCard()?.logo).toBe(`${apiBaseUrl}${platform.compactLogoPath()}`);

    await click("branding-compact-logo-remove");
    const dialog = required("branding-remove-dialog").textContent;
    expect(dialog).toContain("Remove the icon?");
    expect(dialog).toContain("The logo shows in its place, wherever the sidebar showed the icon.");
    await confirm("branding-remove-dialog", "Remove icon");

    expect(writes(platform)).toEqual([
      expect.objectContaining({
        body: { revision: 1 },
        method: "DELETE",
        path: "/api/v1/installation/settings/compact-logo",
      }),
    ]);
    expect(required("branding-compact-logo-removed").textContent).toBe("Removed");
    expect(query("branding-compact-logo-preview")).toBeNull();
    expect(required("branding-logo-preview").getAttribute("src")).toBe(full);
    // The Logo stands in beside the name.
    expect(sidebarCard()).toEqual({ logo: full, name: NAME });
    expect(document.activeElement).toBe(required("branding-compact-logo-choose"));
  });

  it("says, before removing the Logo, that the Icon takes its place", async () => {
    await render("/settings/branding", { compactLogo: true, logo: true, name: NAME });
    await click("branding-logo-remove");
    const dialog = required("branding-remove-dialog").textContent;
    expect(dialog).toContain("Remove the logo?");
    expect(dialog).toContain(
      "The icon shows in its place, on the sign-in page and wherever the sidebar showed the logo.",
    );
    await confirm("branding-remove-dialog", "Cancel");

    // With no Icon, the logo comes off everywhere.
    await click("branding-compact-logo-remove");
    await confirm("branding-remove-dialog", "Remove icon");
    await click("branding-logo-remove");
    expect(required("branding-remove-dialog").textContent).toContain(
      "The logo comes off the sign-in page, the sidebar, and everywhere else it shows.",
    );
  });

  it("refuses a stale Icon change on its own revision, and shows the settings as they are", async () => {
    const { platform } = await render("/settings/branding", { name: NAME, sidebar: "both" });
    platform.changeElsewhere({ compactLogo: true });

    await chooseFile(png(), "branding-compact-logo");

    expect(writes(platform)).toEqual([
      expect.objectContaining({
        path: "/api/v1/installation/settings/compact-logo",
        search: "?revision=0",
      }),
    ]);
    expect(required("branding-action-failure").textContent).toContain(
      "Someone changed this since you opened the page",
    );
    expect(required("branding-compact-logo-preview").getAttribute("src")).toBe(
      `${apiBaseUrl}${platform.compactLogoPath()}`,
    );
  });
});
