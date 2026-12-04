import { MODULE_UI_ABI_VERSION } from "@ekklesia/module-ui-sdk";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { HostApp } from "../../src/browser/HostApp.js";
import { createMemoryHostHistory, type MemoryHostHistory } from "../../src/browser/host-history.js";
import { createMemoryHostViewport } from "../../src/browser/host-viewport.js";
import { createMemorySidebarPreference } from "../../src/browser/sidebar-preference.js";
import { parseDashboardPath } from "../../src/dashboard-routes.js";
import type { AccessServer } from "./access-server.js";
import { act, beginSteps, endSteps } from "./react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * The DOM side of the access page tests: one HostApp per test, rendered against an
 * {@link AccessServer}, and the few gestures the tests use. Every test also proves the pages never
 * reach for a browser-native dialog.
 */

export const apiBaseUrl = "https://dashboard.example.test";

export interface AccessDom {
  readonly container: () => HTMLDivElement;
  readonly render: (
    path: string,
    server: AccessServer,
    options?: {
      readonly strict?: boolean;
      readonly history?: MemoryHostHistory;
      readonly now?: () => Date;
      /** A rate limit's monotonic clock, in milliseconds. */
      readonly monotonic?: () => number;
      readonly timeZone?: string;
      readonly compact?: boolean;
    },
  ) => Promise<{ history: MemoryHostHistory; titles: string[] }>;
  readonly rerender: () => Promise<void>;
  readonly unmount: () => Promise<void>;
  readonly query: (testId: string) => HTMLElement | null;
  readonly required: (testId: string) => HTMLElement;
  readonly all: (testId: string) => HTMLElement[];
  readonly text: () => string;
}

export function setupAccessDom(): AccessDom {
  let container: HTMLDivElement;
  let root: Root | undefined;
  let consoleError: ReturnType<typeof vi.spyOn>;
  let element: (() => React.ReactElement) | undefined;
  const natives = { alert: vi.fn(), confirm: vi.fn(), prompt: vi.fn() };

  beforeEach(() => {
    beginSteps();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // The test DOM may not define them; each is replaced by a recorder either way.
    for (const name of ["alert", "confirm", "prompt"] as const) {
      natives[name] = vi.fn();
      Object.defineProperty(window, name, {
        configurable: true,
        value: natives[name],
        writable: true,
      });
    }
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(async () => {
    await endSteps(() => root?.unmount());
    container.remove();
    consoleError.mockRestore();
    // No access page ever asks the browser's own alert, confirm, or prompt.
    expect(natives.alert).not.toHaveBeenCalled();
    expect(natives.confirm).not.toHaveBeenCalled();
    expect(natives.prompt).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  const query = (testId: string) =>
    container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  return {
    all: (testId) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)],
    container: () => container,
    query,
    render: async (path, server, options = {}) => {
      const history = options.history ?? createMemoryHostHistory(path);
      const titles: string[] = [];
      const config = { apiBaseUrl, fetch: server.fetch };
      const viewport = createMemoryHostViewport(options.compact ?? false);
      const sidebarPreference = createMemorySidebarPreference();
      const clock = {
        ...(options.monotonic === undefined ? {} : { monotonic: options.monotonic }),
        now: options.now ?? (() => new Date("2026-11-20T12:00:00.000Z")),
        timeZone: options.timeZone ?? "Europe/London",
        locale: "en-GB",
      };
      const importModule = async () => ({
        default: { abi: MODULE_UI_ABI_VERSION, id: "x", mount() {}, version: "0.1.0" },
      });
      element = () => {
        const app = (
          <HostApp
            accessClock={clock}
            config={config}
            history={history}
            importModule={importModule as never}
            setDocumentTitle={(title) => titles.push(title)}
            sidebarPreference={sidebarPreference}
            viewport={viewport}
          />
        );
        return options.strict ? <StrictMode>{app}</StrictMode> : app;
      };
      await act(async () => {
        root?.render((element as () => React.ReactElement)());
      });
      await settle();
      return { history, titles };
    },
    rerender: async () => {
      await act(async () => {
        if (element) root?.render(element());
      });
      await settle();
    },
    required: (testId) => {
      const found = query(testId);
      if (!found) {
        throw new Error(`missing ${testId}`);
      }
      return found;
    },
    text: () => {
      // What a person reads: the page's text, without its style sheets.
      const copy = container.cloneNode(true) as HTMLElement;
      for (const sheet of copy.querySelectorAll("style, script")) sheet.remove();
      return plain(copy.textContent);
    },
    unmount: async () => {
      await act(async () => {
        root?.unmount();
      });
      root = createRoot(container);
    },
  };
}

/** Text as read: without the invisible marks that isolate names from the sentence around them. */
export function plain(text: string | null | undefined): string {
  return (text ?? "").replace(/[\u2068\u2069]/gu, "");
}

/** Lets pending requests and their renders settle. */
export async function settle(rounds = 8): Promise<void> {
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

export async function click(target: Element | null): Promise<void> {
  if (!target) throw new Error("nothing to click");
  await act(async () => {
    (target as HTMLElement).click();
  });
  await settle();
}

export async function type(target: Element | null, value: string): Promise<void> {
  if (!target) throw new Error("nothing to type into");
  const input = target as HTMLInputElement;
  await act(async () => {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The button in `scope` whose text is exactly `label`. */
export function button(scope: Element | null, label: string): HTMLButtonElement | null {
  return (
    ([...(scope?.querySelectorAll("button") ?? [])].find(
      (candidate) => candidate.textContent?.trim() === label,
    ) as HTMLButtonElement | undefined) ?? null
  );
}

export async function submit(form: Element | null): Promise<void> {
  if (!form) throw new Error("no form");
  await act(async () => {
    (form as HTMLFormElement).requestSubmit();
  });
  await settle();
}

/** Opens a SelectMenu and chooses an option by its label, as a pointer would. */
export async function choose(
  container: HTMLElement,
  trigger: HTMLElement | null,
  label: string,
): Promise<void> {
  if (!trigger) throw new Error("no select menu");
  await click(trigger);
  const listId = trigger.getAttribute("aria-controls") ?? "";
  const option = [...(container.querySelector(`#${CSS.escape(listId)}`)?.children ?? [])].find(
    (candidate) => candidate.textContent === label,
  ) as HTMLElement | undefined;
  if (!option) {
    throw new Error(`no option ${label}`);
  }
  await click(option);
}

/** Every link on screen leads somewhere that exists: a shipped page, never a reserved or unknown
 * one. */
export function expectNoBrokenLinks(container: HTMLElement): void {
  for (const link of container.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href") ?? "";
    if (/^https?:/u.test(href)) continue;
    const url = new URL(href, apiBaseUrl);
    expect(parseDashboardPath(url.pathname).kind, href).not.toBe("not-found");
  }
}
