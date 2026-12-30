import type { ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDENTITY_WAIT_MS, sidebarBrand, titleWithName } from "../src/browser/branding.js";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory } from "../src/browser/host-history.js";
import { createMemoryHostViewport } from "../src/browser/host-viewport.js";
import { ShellBrand, WIDE_LOGO_RATIO } from "../src/browser/ShellNavigation.js";
import { SHELL_STYLESHEET } from "../src/browser/shell-styles.js";
import { createMemorySidebarPreference } from "../src/browser/sidebar-preference.js";
import { SidebarPreview, sidebarChoiceNote } from "../src/browser/sidebar-preview.js";
import { PairingScreen } from "../src/display/PairingScreen.js";
import { NO_SETTINGS_ACCESS } from "../src/host-protocol.js";
import {
  type InstallationPresentation,
  NEUTRAL_PRESENTATION,
  SIDEBAR_CHOICES,
  type SidebarChoice,
} from "../src/installation-protocol.js";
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
 * The church's identity at run time (ADR 0102 §9, slice S4c; ADR 0133; DESIGN.md §2.1, §4.2): the
 * sidebar's identity card for each of the five sidebar choices, sign-in and recovery, the browser
 * tab, and a display's pairing screen.
 *
 * The rule these tests hold (the maintainer's decision, 2026-12-05): the sidebar choice is the
 * sidebar's alone. Sign-in shows the configured name and logo for every choice, `name` and `hidden`
 * included. Until the church sets its own, the product's name and icon stand in for them on the
 * Dashboard, its sign-in pages and the browser tab, and nowhere else (ADR 0144); when the server
 * hasn't said what the church set, every screen is neutral.
 */

const apiBaseUrl = "https://api.example.test";
const NAME = "Grace Church";
const DIGEST = "c0".repeat(32);
const LOGO_URL = `${apiBaseUrl}/api/v1/installation/logo/${DIGEST}`;
const COMPACT_LOGO_URL = `${apiBaseUrl}/api/v1/installation/logo/${"d0".repeat(32)}`;
/** The fake server's first logo: its address is its digest. */
const SERVED_LOGO_URL = `${apiBaseUrl}/api/v1/installation/logo/${"1".padStart(64, "0")}`;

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

async function show(element: ReactElement): Promise<void> {
  await act(async () => {
    root.render(element);
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

function presentation(
  sidebar: SidebarChoice,
  identity: { readonly name?: boolean; readonly logo?: boolean; readonly compactLogo?: boolean } = {
    logo: true,
    name: true,
  },
): InstallationPresentation {
  return {
    compactLogo: identity.compactLogo
      ? { mediaType: "image/svg+xml", url: COMPACT_LOGO_URL }
      : null,
    logo: identity.logo ? { mediaType: "image/png", url: LOGO_URL } : null,
    name: identity.name ? NAME : null,
    sidebar,
  };
}

/** What a person can read: the page's text without its stylesheet, whose class names are code. */
function readable(): string {
  const copy = container.cloneNode(true) as HTMLElement;
  for (const element of copy.querySelectorAll("style, script")) {
    element.remove();
  }
  return copy.textContent ?? "";
}

/** The logo is only ever an image, by its own address: never markup put into the page. The product's
 * own icon is the one drawing there (ADR 0144). */
function expectImageOnly(scope: Element, url: string = LOGO_URL): void {
  expect(
    scope.querySelector(
      "svg:not(.ek-shell-product-icon), object, embed, iframe, use, foreignObject",
    ),
  ).toBeNull();
  for (const image of scope.querySelectorAll("img")) {
    expect(image.getAttribute("src")).toBe(url);
  }
}

describe("the sidebar's identity card, for each of the five choices", () => {
  // Every choice against every combination of a name and one logo, the full one as an installation
  // from before ADR 0133 has it, expanded and on the collapsed rail.
  const cases: readonly {
    readonly sidebar: SidebarChoice;
    readonly name: boolean;
    readonly logo: boolean;
    readonly expanded: "name" | "logo" | "both" | "none";
    readonly collapsed: "logo" | "none";
    /** The product's icon stands in for the logo (ADR 0144). */
    readonly product?: true;
  }[] = [
    { collapsed: "none", expanded: "name", logo: true, name: true, sidebar: "name" },
    { collapsed: "none", expanded: "name", logo: false, name: true, sidebar: "name" },
    { collapsed: "none", expanded: "none", logo: true, name: false, sidebar: "name" },
    // Nothing set: the product stands in, as the choice asks.
    { collapsed: "none", expanded: "name", logo: false, name: false, sidebar: "name" },
    // Compact logo only, with only the full logo: the full logo stands in for it.
    { collapsed: "logo", expanded: "logo", logo: true, name: true, sidebar: "compact-logo" },
    { collapsed: "none", expanded: "name", logo: false, name: true, sidebar: "compact-logo" },
    { collapsed: "logo", expanded: "logo", logo: true, name: false, sidebar: "compact-logo" },
    {
      collapsed: "logo",
      expanded: "logo",
      logo: false,
      name: false,
      product: true,
      sidebar: "compact-logo",
    },
    { collapsed: "logo", expanded: "logo", logo: true, name: true, sidebar: "logo" },
    // Until there is a logo, "Full logo only" shows the name.
    { collapsed: "none", expanded: "name", logo: false, name: true, sidebar: "logo" },
    { collapsed: "logo", expanded: "logo", logo: true, name: false, sidebar: "logo" },
    {
      collapsed: "logo",
      expanded: "both",
      logo: false,
      name: false,
      product: true,
      sidebar: "logo",
    },
    { collapsed: "logo", expanded: "both", logo: true, name: true, sidebar: "both" },
    // The one place the product's icon sits with the church's name.
    {
      collapsed: "logo",
      expanded: "both",
      logo: false,
      name: true,
      product: true,
      sidebar: "both",
    },
    { collapsed: "logo", expanded: "logo", logo: true, name: false, sidebar: "both" },
    {
      collapsed: "logo",
      expanded: "both",
      logo: false,
      name: false,
      product: true,
      sidebar: "both",
    },
    { collapsed: "none", expanded: "none", logo: true, name: true, sidebar: "hidden" },
    { collapsed: "none", expanded: "none", logo: false, name: true, sidebar: "hidden" },
    { collapsed: "none", expanded: "none", logo: true, name: false, sidebar: "hidden" },
    { collapsed: "none", expanded: "none", logo: false, name: false, sidebar: "hidden" },
  ];

  it("covers every choice", () => {
    expect(new Set(cases.map((item) => item.sidebar))).toEqual(new Set(SIDEBAR_CHOICES));
    expect(cases).toHaveLength(SIDEBAR_CHOICES.length * 4);
  });

  for (const item of cases) {
    const label = `${item.sidebar}, ${item.name ? "a name" : "no name"}, ${item.logo ? "a logo" : "no logo"}`;

    it(`${label}: expanded shows ${item.expanded}, collapsed shows ${item.collapsed}`, async () => {
      const shown = presentation(item.sidebar, { logo: item.logo, name: item.name });

      await show(<ShellBrand collapsed={false} presentation={shown} />);
      if (item.expanded === "none") {
        // No card, and so no space kept for one.
        expect(query("shell-brand")).toBeNull();
        expect(container.childNodes).toHaveLength(0);
      } else {
        const brand = required("shell-brand");
        expect(brand.dataset.brand).toBe(item.expanded);
        expect(query("shell-brand-name")?.textContent).toBe(
          item.expanded === "logo" ? undefined : item.name ? NAME : "Ekklesia",
        );
        const productIcon = query("shell-brand-product-icon");
        expect(productIcon !== null).toBe(item.product === true);
        expect(query("shell-brand-logo") !== null).toBe(
          item.expanded !== "name" && item.product !== true,
        );
        if (productIcon !== null) {
          // Beside the name it adds no words; alone it is named.
          expect(productIcon.getAttribute("aria-hidden")).toBe(
            item.expanded === "both" ? "true" : null,
          );
          expect(productIcon.getAttribute("aria-label")).toBe(
            item.expanded === "both" ? null : "Ekklesia",
          );
        }
        expect(brand.querySelector("h1, h2, h3")).toBeNull();
        expectImageOnly(brand);
      }

      await show(<ShellBrand collapsed presentation={shown} />);
      if (item.collapsed === "none") {
        expect(query("shell-brand")).toBeNull();
      } else if (item.product === true) {
        expect(query("shell-brand-logo")).toBeNull();
        expect(required("shell-brand-product-icon").getAttribute("aria-label")).toBe(
          item.name ? NAME : "Ekklesia",
        );
        expect(query("shell-brand-name")).toBeNull();
      } else {
        expect(query("shell-brand-logo")?.getAttribute("src")).toBe(LOGO_URL);
        expect(query("shell-brand-name")).toBeNull();
      }
      expect(sidebarBrand(shown, true) === undefined).toBe(item.collapsed === "none");
    });
  }

  it("names the logo by the church's name when it stands alone, and not when the name is beside it", async () => {
    await show(<ShellBrand collapsed={false} presentation={presentation("logo")} />);
    expect(required("shell-brand-logo").getAttribute("alt")).toBe(NAME);

    await show(<ShellBrand collapsed={false} presentation={presentation("both")} />);
    expect(required("shell-brand-logo").getAttribute("alt")).toBe("");

    await show(
      <ShellBrand collapsed={false} presentation={presentation("logo", { logo: true })} />,
    );
    expect(required("shell-brand-logo").getAttribute("alt")).toBe("");
  });

  it("drops a logo that fails to load rather than showing it broken", async () => {
    await show(<ShellBrand collapsed={false} presentation={presentation("both")} />);
    await act(async () => {
      required("shell-brand-logo").dispatchEvent(new Event("error"));
    });

    expect(query("shell-brand-logo")).toBeNull();
    expect(required("shell-brand-name").textContent).toBe(NAME);

    // A fresh card (another page load) on the collapsed rail: with the logo gone, nothing is left.
    await show(<ShellBrand collapsed key="rail" presentation={presentation("logo")} />);
    await act(async () => {
      required("shell-brand-logo").dispatchEvent(new Event("error"));
    });
    expect(query("shell-brand")).toBeNull();
  });
});

/** The signed-in Dashboard, or sign-in, over the fake identity routes. */
async function renderHost(
  identity: FakeIdentity | "fails",
  options: {
    readonly signedIn?: boolean;
    readonly compact?: boolean;
    readonly collapsed?: boolean;
    readonly path?: string;
    /** The presentation never answers, or answers only after this many milliseconds. */
    readonly presentation?: "stalls" | number;
  } = {},
): Promise<{
  readonly titles: string[];
  readonly platform: InstallationPlatform;
  /** Whether the shell gave up on the presentation request. */
  readonly presentationAbandoned: () => boolean;
}> {
  const platform = createInstallationPlatform(identity === "fails" ? {} : identity);
  const titles: string[] = [];
  let abandoned = false;
  const fetchImplementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = new URL(url).pathname;
    if (path === "/api/v1/installation/presentation" && identity === "fails") {
      return Response.json({ code: "INSTALLATION_READ_FAILED" }, { status: 503 });
    }
    if (path === "/api/v1/installation/presentation" && options.presentation !== undefined) {
      // A stalled or slow server: nothing until the delay passes, if it ever does, and an abort
      // ends the request as a browser's fetch would.
      const delay = options.presentation;
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener(
          "abort",
          () => {
            abandoned = true;
            reject(new DOMException("aborted", "AbortError"));
          },
          { once: true },
        );
        if (delay !== "stalls") {
          setTimeout(resolve, delay);
        }
      });
    }
    const handled = platform.handle(url, init);
    if (handled !== undefined) {
      return handled;
    }
    if (path === "/api/v1/principal") {
      return Response.json(
        options.signedIn === false
          ? { kind: "anonymous" }
          : { kind: "authenticated", userId: "user-1" },
      );
    }
    if (path === "/api/v1/dashboard/navigation") {
      return Response.json({ groups: [], ungrouped: [] });
    }
    if (path === "/api/v1/dashboard/settings") {
      return Response.json({ access: NO_SETTINGS_ACCESS, modules: [], sections: [] });
    }
    return Response.json({ code: "NOT_FOUND" }, { status: 404 });
  }) as unknown as typeof fetch;
  await act(async () => {
    root.render(
      <HostApp
        config={{ apiBaseUrl, fetch: fetchImplementation }}
        history={createMemoryHostHistory(options.path ?? "/")}
        setDocumentTitle={(title) => titles.push(title)}
        sidebarPreference={createMemorySidebarPreference(
          options.collapsed ? "collapsed" : undefined,
        )}
        viewport={createMemoryHostViewport(options.compact ?? false)}
      />,
    );
  });
  await settle();
  return { platform, presentationAbandoned: () => abandoned, titles };
}

/** Lets real time pass, in small steps, until `ready` holds or `withinMs` is up. */
async function waitUntil(ready: () => boolean, withinMs: number): Promise<boolean> {
  const deadline = Date.now() + withinMs;
  while (!ready() && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  return ready();
}

describe("the Dashboard's sidebar, for each of the five choices", () => {
  it("collapses and expands at once, with no slide that lays the card out again at each step", async () => {
    // A sliding width drew the name and the logo at every width in between (the name rewrapping,
    // the logo squeezed), which read as the card redrawing itself.
    const start = SHELL_STYLESHEET.indexOf("\n.ek-shell-sidebar {");
    expect(start).toBeGreaterThanOrEqual(0);
    const rule = SHELL_STYLESHEET.slice(start, SHELL_STYLESHEET.indexOf("\n}", start + 1));
    expect(rule).not.toMatch(/transition/u);
    expect(SHELL_STYLESHEET).not.toMatch(/transition:[^;]*\bwidth\b/u);

    await renderHost({ logo: true, name: NAME, sidebar: "both" });
    const aside = required("host-sidebar");
    expect(aside.style.width).toBe("16rem");
    await act(async () => {
      required("sidebar-toggle").click();
    });
    expect(aside.style.width).toBe("4.5rem");
    expect(query("shell-brand-name")).toBeNull();
  });

  for (const sidebar of SIDEBAR_CHOICES) {
    it(`${sidebar}: the sidebar, the collapsed rail and the phone drawer follow the choice`, async () => {
      await renderHost({ logo: true, name: NAME, sidebar });
      const aside = required("host-sidebar");
      const top = query("sidebar-top");
      const brand = query("shell-brand");
      if (sidebar === "hidden") {
        // Hidden removes the whole identity row and its space (DESIGN.md §4.2, ADR 0134 §4): the
        // navigation starts at the top, and the toggle sits just above the account area.
        expect(brand).toBeNull();
        expect(top).toBeNull();
        expect(aside.firstElementChild?.className).toBe("ek-shell-sidebar__scroll");
        const row = required("sidebar-toggle-row");
        expect(row.contains(required("sidebar-toggle"))).toBe(true);
        expect(row.nextElementSibling?.className).toBe("ek-shell-sidebar__bottom");
      } else {
        expect(brand?.dataset.brand).toBe(
          sidebar === "compact-logo" || sidebar === "logo" ? "logo" : sidebar,
        );
        expect(top?.firstElementChild).toBe(brand);
        expect(top?.contains(required("sidebar-toggle"))).toBe(true);
        expect(query("sidebar-toggle-row")).toBeNull();
        expectImageOnly(brand as HTMLElement, SERVED_LOGO_URL);
      }
      expect(readable()).not.toMatch(/ekklesia/iu);

      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await renderHost({ logo: true, name: NAME, sidebar }, { collapsed: true });
      expect(query("shell-brand-logo") !== null).toBe(sidebar !== "name" && sidebar !== "hidden");
      expect(query("shell-brand-name")).toBeNull();
      // Collapsed, the toggle stays where it was expanded: at the top, or with Hidden at the bottom.
      expect(query("sidebar-top") === null).toBe(sidebar === "hidden");
      expect(query("sidebar-toggle-row") !== null).toBe(sidebar === "hidden");
      expect(required("sidebar-toggle").getAttribute("aria-label")).toBe("Expand navigation");

      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await renderHost({ logo: true, name: NAME, sidebar }, { compact: true });
      await act(async () => {
        required("mobile-navigation-trigger").click();
      });
      const drawer = required("navigation-drawer");
      expect(drawer.querySelector('[data-testid="shell-brand"]') === null).toBe(
        sidebar === "hidden",
      );
      expect(drawer.contains(required("navigation-drawer-close"))).toBe(true);
    });
  }

  it("shows the product's name and icon with nothing configured, and nothing when the identity can't be read (ADR 0144)", async () => {
    await renderHost({ sidebar: "both" });
    expect(required("shell-brand-name").textContent).toBe("Ekklesia");
    expect(query("shell-brand-product-icon")).not.toBeNull();
    expect(query("host-sidebar")).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await renderHost("fails");
    expect(query("host-sidebar")).not.toBeNull();
    expect(query("shell-brand")).toBeNull();
  });
});

describe("sign-in and recovery show the name and the logo, whatever the sidebar's choice", () => {
  for (const sidebar of SIDEBAR_CHOICES) {
    it(`${sidebar}: "Sign in to" the church, its logo above, and the tab named for it`, async () => {
      const { titles } = await renderHost({ logo: true, name: NAME, sidebar }, { signedIn: false });

      const login = required("host-login");
      expect(login.querySelector("h1")?.textContent).toBe(`Sign in to ${NAME}`);
      expect(required("auth-identity-logo").getAttribute("src")).toBe(SERVED_LOGO_URL);
      expect(required("auth-identity-logo").getAttribute("alt")).toBe("");
      // The heading says the name; it isn't said twice.
      expect(query("auth-identity-name")).toBeNull();
      expectImageOnly(login, SERVED_LOGO_URL);
      expect(titles.at(-1)).toBe(`Sign in · ${NAME}`);

      // Recovery shows both above its own heading.
      await act(async () => {
        required("login-forgot-password").click();
      });
      expect(required("auth-identity-name").textContent).toBe(NAME);
      expect(required("auth-identity-logo").getAttribute("src")).toBe(SERVED_LOGO_URL);
      expect(required("host-forgot-password").querySelector("h1")?.textContent).toBe(
        "Reset your password",
      );
    });
  }

  it("shows the name alone when there is no logo, and the logo alone when there is no name", async () => {
    await renderHost({ name: NAME, sidebar: "logo" }, { signedIn: false });
    expect(required("host-login").querySelector("h1")?.textContent).toBe(`Sign in to ${NAME}`);
    // Never the product's icon with the church's name on sign-in, which everyone sees (ADR 0144).
    expect(query("auth-identity")).toBeNull();

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    const { titles } = await renderHost({ logo: true, sidebar: "name" }, { signedIn: false });
    expect(required("host-login").querySelector("h1")?.textContent).toBe("Sign in");
    expect(required("auth-identity-logo").getAttribute("src")).toBe(SERVED_LOGO_URL);
    expect(titles.at(-1)).toBe("Sign in");
  });

  it("shows the product's name and icon with nothing configured (ADR 0144)", async () => {
    const { titles } = await renderHost({}, { signedIn: false });

    expect(required("host-login").querySelector("h1")?.textContent).toBe("Sign in to Ekklesia");
    expect(required("auth-identity-product-icon").getAttribute("aria-hidden")).toBe("true");
    expect(query("auth-identity-name")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(titles.at(-1)).toBe("Sign in · Ekklesia");

    await act(async () => {
      required("login-forgot-password").click();
    });
    expect(required("auth-identity-name").textContent).toBe("Ekklesia");
    expect(query("auth-identity-product-icon")).not.toBeNull();
  });

  it("is neutral when the identity can't be read: a church's own is never shown as the product's", async () => {
    const { titles } = await renderHost("fails", { signedIn: false });

    expect(required("host-login").querySelector("h1")?.textContent).toBe("Sign in");
    expect(query("auth-identity")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(readable()).not.toMatch(/ekklesia/iu);
    expect(titles.at(-1)).toBe("Sign in");
  });
});

describe("sign-in never depends on the church's identity answering", () => {
  it("shows neutral sign-in, ready to use, when the identity read stalls, and abandons the read", async () => {
    const started = Date.now();
    const { presentationAbandoned, titles } = await renderHost(
      { logo: true, name: NAME, sidebar: "hidden" },
      { presentation: "stalls", signedIn: false },
    );

    expect(await waitUntil(() => query("host-login") !== null, IDENTITY_WAIT_MS + 1000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(IDENTITY_WAIT_MS + 1000);
    expect(required("host-login").querySelector("h1")?.textContent).toBe("Sign in");
    expect(query("auth-identity")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(titles.at(-1)).toBe("Sign in");
    expect(presentationAbandoned()).toBe(true);
    // The form is the ordinary one, and takes an address.
    const email = required("login-email") as HTMLInputElement;
    expect(email.disabled).toBe(false);
    expect((required("login-password") as HTMLInputElement).disabled).toBe(false);
  });

  it("starts the signed-in Dashboard too, with no identity card, when the identity read stalls", async () => {
    await renderHost(
      { logo: true, name: NAME, sidebar: "both" },
      { presentation: "stalls", signedIn: true },
    );

    expect(await waitUntil(() => query("host-sidebar") !== null, IDENTITY_WAIT_MS + 1000)).toBe(
      true,
    );
    expect(query("shell-brand")).toBeNull();
  });

  it("still shows the identity when it answers after the principal, within the wait", async () => {
    await renderHost(
      { logo: true, name: NAME, sidebar: "hidden" },
      { presentation: 150, signedIn: false },
    );

    expect(await waitUntil(() => query("host-login") !== null, IDENTITY_WAIT_MS)).toBe(true);
    expect(required("host-login").querySelector("h1")?.textContent).toBe(`Sign in to ${NAME}`);
    expect(required("auth-identity-logo").getAttribute("src")).toBe(SERVED_LOGO_URL);
  });
});

describe("the browser tab", () => {
  it("names the page and then the church, for every sidebar choice", async () => {
    for (const sidebar of SIDEBAR_CHOICES) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      const { titles } = await renderHost({ logo: true, name: NAME, sidebar });
      expect(titles.at(-1), sidebar).toBe(`Overview · ${NAME}`);
    }
  });

  it("names the product with nothing configured, and the page alone with a logo and no name", async () => {
    expect(titleWithName("Overview", presentation("both", {}))).toBe("Overview · Ekklesia");

    const { titles } = await renderHost({ logo: true, sidebar: "both" });
    expect(titles.at(-1)).toBe("Overview");
    expect(titleWithName("Overview", NEUTRAL_PRESENTATION)).toBe("Overview");
  });
});

describe("a display's pairing screen", () => {
  function pairingFetch(presentationAnswer: () => Response) {
    return vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/api/v1/installation/presentation") {
        return presentationAnswer();
      }
      if (path === "/api/v1/device-pairing/requests") {
        return Response.json(
          { code: "482913", expiresAt: "2026-10-16T12:10:00.000Z", pollIntervalMs: 60_000 },
          { status: 201 },
        );
      }
      return Response.json({ status: "pending" });
    }) as unknown as typeof fetch;
  }

  it("shows the church's name as a heading above the code", async () => {
    await show(
      <PairingScreen
        config={{
          apiBaseUrl,
          fetch: pairingFetch(() =>
            Response.json({ compactLogo: null, logo: null, name: NAME, sidebar: "hidden" }),
          ),
        }}
        moduleId={undefined}
        onRetry={() => undefined}
      />,
    );
    await settle();

    expect(required("display-pairing-name").tagName).toBe("H1");
    expect(required("display-pairing-name").textContent).toBe(NAME);
    expect(required("display-pairing-code").textContent).toBe("482913");
  });

  it("is neutral when no name is set, or it can't be read: the product never stands in here (ADR 0144)", async () => {
    for (const answer of [
      () => Response.json({ compactLogo: null, logo: null, name: null, sidebar: "name" }),
      () => Response.json({ code: "INSTALLATION_READ_FAILED" }, { status: 503 }),
    ]) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await show(
        <PairingScreen
          config={{ apiBaseUrl, fetch: pairingFetch(answer) }}
          moduleId={undefined}
          onRetry={() => undefined}
        />,
      );
      await settle();

      expect(query("display-pairing-name")).toBeNull();
      expect(required("display-pairing-code").textContent).toBe("482913");
      expect(readable()).not.toMatch(/ekklesia/iu);
    }
  });
});

describe("a logo keeps its own shape beside the name", () => {
  /** The logo finishes loading at its own size, as a browser reports it. */
  async function loaded(width: number, height: number): Promise<void> {
    const image = required("shell-brand-logo") as HTMLImageElement;
    Object.defineProperty(image, "naturalWidth", { configurable: true, value: width });
    Object.defineProperty(image, "naturalHeight", { configurable: true, value: height });
    await act(async () => {
      image.dispatchEvent(new Event("load"));
    });
  }

  it("puts a wordmark above the name, and leaves a square logo beside it", async () => {
    await show(<ShellBrand collapsed={false} presentation={presentation("both")} />);
    await loaded(64, 64);
    expect(required("shell-brand").dataset.stacked).toBeUndefined();

    await show(<ShellBrand collapsed={false} key="wide" presentation={presentation("both")} />);
    await loaded(64 * WIDE_LOGO_RATIO, 64);
    expect(required("shell-brand").dataset.stacked).toBe("true");
    expect(required("shell-brand-name").textContent).toBe(NAME);
  });

  it("stacks only when the name is there too", async () => {
    await show(<ShellBrand collapsed={false} presentation={presentation("logo")} />);
    await loaded(400, 40);
    expect(required("shell-brand").dataset.stacked).toBeUndefined();
  });
});

describe("Settings → Navigation's picture draws the sidebar's own card", () => {
  it("draws it as a picture: no test ids, no alt text, nothing that a block can't sit in", async () => {
    await show(<SidebarPreview choice="logo" presentation={presentation("name")} />);

    const brand = container.querySelector(".ek-shell-brand");
    expect(brand?.tagName).toBe("SPAN");
    expect(brand?.getAttribute("data-brand")).toBe("logo");
    expect(container.querySelector("[data-testid]")).toBeNull();
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("");
    expect(container.querySelector("div")).toBeNull();
    // The collapse button's icon is the shell's own; the church's logo is only ever an image.
    expectImageOnly(brand as Element);
  });

  it("draws each choice from the presentation it is given, not the one saved", async () => {
    for (const choice of SIDEBAR_CHOICES) {
      await show(<SidebarPreview choice={choice} presentation={presentation("hidden")} />);
      const expected = sidebarBrand(presentation(choice), false);
      const brand = container.querySelector(".ek-shell-brand");
      expect(brand?.getAttribute("data-brand") ?? undefined).toBe(
        expected === undefined
          ? undefined
          : expected.logoUrl === undefined && expected.productIcon === undefined
            ? "name"
            : expected.name === undefined
              ? "logo"
              : "both",
      );
    }
  });

  it("notes only what is missing for the choice", () => {
    // In the order offered: Name, Logo, Icon, Name and icon, Hidden.
    expect(SIDEBAR_CHOICES).toEqual(["name", "logo", "compact-logo", "both", "hidden"]);
    const all = presentation("name", { compactLogo: true, logo: true, name: true });
    const bare = presentation("name", { logo: false, name: false });
    const nameOnly = presentation("name", { logo: false, name: true });
    const fullOnly = presentation("name", { logo: true, name: true });
    const compactOnly = presentation("name", { compactLogo: true, name: true });
    const logosNoName = presentation("name", { compactLogo: true, logo: true, name: false });
    const notes = (shown: InstallationPresentation) =>
      SIDEBAR_CHOICES.map((choice) => sidebarChoiceNote(shown, choice));
    expect(notes(all)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(notes(bare)).toEqual([
      "No name yet",
      "No logo yet",
      "No icon yet",
      "No name or icon yet",
      undefined,
    ]);
    expect(notes(nameOnly)).toEqual([
      undefined,
      "No logo yet",
      "No icon yet",
      "No icon yet",
      undefined,
    ]);
    // A logo stands in for the other: the note says which one isn't there.
    expect(notes(fullOnly)).toEqual([
      undefined,
      undefined,
      "No icon yet",
      "No icon yet",
      undefined,
    ]);
    expect(notes(compactOnly)).toEqual([undefined, "No logo yet", undefined, undefined, undefined]);
    expect(notes(logosNoName)).toEqual([
      "No name yet",
      undefined,
      undefined,
      "No name yet",
      undefined,
    ]);
  });
});

describe("two logos: each place shows the one its choice names (ADR 0133)", () => {
  type Shown = "full" | "compact" | "product" | "name" | "nothing";
  // Every choice against every combination of the two logos, with a name:
  // [full, compact] -> [expanded logo, collapsed logo] for each choice.
  const cases: readonly {
    readonly sidebar: SidebarChoice;
    readonly full: boolean;
    readonly compact: boolean;
    readonly expanded: Shown;
    readonly collapsed: Shown;
  }[] = [
    { collapsed: "nothing", compact: true, expanded: "name", full: true, sidebar: "name" },
    { collapsed: "nothing", compact: true, expanded: "name", full: false, sidebar: "name" },
    { collapsed: "nothing", compact: false, expanded: "name", full: true, sidebar: "name" },
    { collapsed: "nothing", compact: false, expanded: "name", full: false, sidebar: "name" },
    // Compact logo only: the compact logo, expanded and collapsed; the full one stands in for it.
    {
      collapsed: "compact",
      compact: true,
      expanded: "compact",
      full: true,
      sidebar: "compact-logo",
    },
    { collapsed: "full", compact: false, expanded: "full", full: true, sidebar: "compact-logo" },
    {
      collapsed: "compact",
      compact: true,
      expanded: "compact",
      full: false,
      sidebar: "compact-logo",
    },
    {
      collapsed: "nothing",
      compact: false,
      expanded: "name",
      full: false,
      sidebar: "compact-logo",
    },
    // Full logo only: the full logo with the room to show whole; the rail takes the compact one.
    { collapsed: "compact", compact: true, expanded: "full", full: true, sidebar: "logo" },
    { collapsed: "full", compact: false, expanded: "full", full: true, sidebar: "logo" },
    { collapsed: "compact", compact: true, expanded: "compact", full: false, sidebar: "logo" },
    { collapsed: "nothing", compact: false, expanded: "name", full: false, sidebar: "logo" },
    // Name and logo: the compact logo beside the name; the full one when it is the only one.
    { collapsed: "compact", compact: true, expanded: "compact", full: true, sidebar: "both" },
    { collapsed: "full", compact: false, expanded: "full", full: true, sidebar: "both" },
    { collapsed: "compact", compact: true, expanded: "compact", full: false, sidebar: "both" },
    { collapsed: "product", compact: false, expanded: "product", full: false, sidebar: "both" },
    // Hidden: nothing, wherever.
    { collapsed: "nothing", compact: true, expanded: "nothing", full: true, sidebar: "hidden" },
    { collapsed: "nothing", compact: true, expanded: "nothing", full: false, sidebar: "hidden" },
    { collapsed: "nothing", compact: false, expanded: "nothing", full: true, sidebar: "hidden" },
    { collapsed: "nothing", compact: false, expanded: "nothing", full: false, sidebar: "hidden" },
  ];
  const urlOf = (shown: Shown) =>
    shown === "full" ? LOGO_URL : shown === "compact" ? COMPACT_LOGO_URL : undefined;

  for (const item of cases) {
    const label = `${item.sidebar}, ${item.full ? "a full logo" : "no full logo"}, ${item.compact ? "a compact logo" : "no compact logo"}`;
    it(`${label}: expanded shows ${item.expanded}, collapsed shows ${item.collapsed}`, async () => {
      const shown = presentation(item.sidebar, {
        compactLogo: item.compact,
        logo: item.full,
        name: true,
      });

      await show(<ShellBrand collapsed={false} presentation={shown} />);
      if (item.expanded === "nothing") {
        expect(query("shell-brand")).toBeNull();
        expect(container.childNodes).toHaveLength(0);
      } else {
        const brand = required("shell-brand");
        expect(query("shell-brand-logo")?.getAttribute("src")).toBe(urlOf(item.expanded));
        expect(brand.dataset.logo).toBe(item.expanded === "name" ? undefined : item.expanded);
        // The name shows beside a logo in Name and logo, and alone without a logo; a logo-only
        // choice shows no name beside its logo.
        expect(query("shell-brand-name")?.textContent).toBe(
          (item.sidebar === "logo" || item.sidebar === "compact-logo") && item.expanded !== "name"
            ? undefined
            : NAME,
        );
        // A logo alone is marked as such, so it may use the row's width (the full logo) or a
        // little more height (the compact one).
        if (item.sidebar === "logo" || item.sidebar === "compact-logo") {
          expect(brand.dataset.brand).toBe(item.expanded === "name" ? "name" : "logo");
        }
        expectImageOnly(brand, urlOf(item.expanded));
      }

      await show(<ShellBrand collapsed presentation={shown} />);
      if (item.collapsed === "nothing") {
        expect(query("shell-brand")).toBeNull();
      } else {
        expect(query("shell-brand-product-icon") !== null).toBe(item.collapsed === "product");
        expect(query("shell-brand-logo")?.getAttribute("src")).toBe(urlOf(item.collapsed));
        expect(query("shell-brand-name")).toBeNull();
      }
    });
  }

  it("covers every choice, with every combination of the two logos", () => {
    expect(new Set(cases.map((item) => item.sidebar))).toEqual(new Set(SIDEBAR_CHOICES));
    expect(cases).toHaveLength(SIDEBAR_CHOICES.length * 4);
  });

  it("with no name, Name and logo shows the compact logo alone, and each logo-only choice its own", () => {
    const both = presentation("both", { compactLogo: true, logo: true, name: false });
    expect(sidebarBrand(both, false)).toEqual({ logo: "compact", logoUrl: COMPACT_LOGO_URL });
    expect(sidebarBrand({ ...both, sidebar: "logo" }, false)).toEqual({
      logo: "full",
      logoUrl: LOGO_URL,
    });
    expect(sidebarBrand({ ...both, sidebar: "compact-logo" }, false)).toEqual({
      logo: "compact",
      logoUrl: COMPACT_LOGO_URL,
    });
  });

  it("never leaves the sidebar blank when a logo is removed, unless it is Hidden", () => {
    // Removing either logo, or both, from an installation with a name: every choice but Hidden still
    // shows something, expanded.
    for (const choice of SIDEBAR_CHOICES) {
      for (const logos of [
        { compactLogo: true, logo: false },
        { compactLogo: false, logo: true },
        { compactLogo: false, logo: false },
      ]) {
        const shown = sidebarBrand(presentation(choice, { ...logos, name: true }), false);
        expect(shown === undefined, `${choice} ${JSON.stringify(logos)}`).toBe(choice === "hidden");
      }
    }
  });

  it("keeps a single logo everywhere it showed before: Logo only is Full logo only", () => {
    // An installation from before ADR 0133 has its one logo as the full logo, no compact logo, and
    // one of the four choices it had: each shows exactly what it showed then, `logo` included.
    for (const choice of ["name", "logo", "both", "hidden"] as const) {
      for (const collapsed of [false, true]) {
        const before = sidebarBrand(presentation(choice, { logo: true, name: true }), collapsed);
        expect(before?.logoUrl, `${choice} ${collapsed}`).toBe(
          choice === "logo" || choice === "both" ? LOGO_URL : undefined,
        );
        expect(before?.name, `${choice} ${collapsed}`).toBe(
          !collapsed && (choice === "name" || choice === "both") ? NAME : undefined,
        );
      }
    }
  });

  it("signs in with the full logo, or the compact one when it is the only one", async () => {
    const { platform } = await renderHost(
      { compactLogo: true, logo: true, name: NAME, sidebar: "hidden" },
      { signedIn: false },
    );
    expect(required("auth-identity-logo").getAttribute("src")).toBe(
      `${apiBaseUrl}${platform.logoPath()}`,
    );

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    const compactOnly = await renderHost(
      { compactLogo: true, name: NAME, sidebar: "name" },
      { signedIn: false },
    );
    expect(compactOnly.platform.logoPath()).toBeNull();
    expect(required("auth-identity-logo").getAttribute("src")).toBe(
      `${apiBaseUrl}${compactOnly.platform.compactLogoPath()}`,
    );
    expect(required("host-login").querySelector("h1")?.textContent).toBe(`Sign in to ${NAME}`);
  });

  it("shows the compact logo on the Dashboard's collapsed rail, and beside the name when expanded", async () => {
    const { platform } = await renderHost(
      { compactLogo: true, logo: true, name: NAME, sidebar: "both" },
      { collapsed: true },
    );
    const compact = `${apiBaseUrl}${platform.compactLogoPath()}`;
    expect(required("shell-brand-logo").getAttribute("src")).toBe(compact);
    expect(query("shell-brand-name")).toBeNull();

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    const expanded = await renderHost({
      compactLogo: true,
      logo: true,
      name: NAME,
      sidebar: "both",
    });
    expect(required("shell-brand-logo").getAttribute("src")).toBe(
      `${apiBaseUrl}${expanded.platform.compactLogoPath()}`,
    );
    expect(required("shell-brand-name").textContent).toBe(NAME);
  });

  it("draws each preview with the logo its choice would use", async () => {
    const both = presentation("name", { compactLogo: true, logo: true, name: true });
    const logoIn = () =>
      container.querySelector(".ek-shell-sidebar-preview img")?.getAttribute("src") ?? undefined;
    await show(<SidebarPreview choice="logo" presentation={both} />);
    expect(logoIn()).toBe(LOGO_URL);
    await show(<SidebarPreview choice="compact-logo" presentation={both} />);
    expect(logoIn()).toBe(COMPACT_LOGO_URL);
    expect(container.querySelector(".ek-shell-brand__name")).toBeNull();
    await show(<SidebarPreview choice="both" presentation={both} />);
    expect(logoIn()).toBe(COMPACT_LOGO_URL);
    await show(<SidebarPreview choice="name" presentation={both} />);
    expect(logoIn()).toBeUndefined();
    await show(<SidebarPreview choice="hidden" presentation={both} />);
    expect(container.querySelector(".ek-shell-brand")).toBeNull();
    // A preview of a choice whose logo is missing shows the other one, as the sidebar would.
    const fullOnly = presentation("name", { logo: true, name: true });
    await show(<SidebarPreview choice="compact-logo" presentation={fullOnly} />);
    expect(logoIn()).toBe(LOGO_URL);
    const compactOnly = presentation("name", { compactLogo: true, name: true });
    await show(<SidebarPreview choice="logo" presentation={compactOnly} />);
    expect(logoIn()).toBe(COMPACT_LOGO_URL);
  });
});
