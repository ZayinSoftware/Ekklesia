import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory } from "../src/browser/host-history.js";
import { createServerPresence } from "../src/server-presence.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Everyone who has the Dashboard open while the server starts again (ADR 0143 §5): it says that it is
 * back in a moment, and then shows the modules there are now, with nothing reloaded.
 */

let container: HTMLDivElement;
let root: Root;
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  beginSteps();
  // A clock that only `until` moves, so how long the server is away doesn't depend on this computer.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await endSteps(() => root.unmount());
  vi.useRealTimers();
  container.remove();
  consoleError.mockRestore();
});

const entry = (id: string, name: string) => ({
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
});

async function until(check: () => void): Promise<void> {
  for (let looks = 1; ; looks++) {
    await act(() => vi.advanceTimersByTimeAsync(2));
    try {
      check();
      return;
    } catch (error) {
      if (looks === 500) throw error;
    }
  }
}

const strip = () => container.querySelector('[data-testid="server-away"]')?.textContent;
const sidebar = () => container.querySelector("nav")?.textContent;

describe("the Dashboard while the server starts again", () => {
  it("says it is back in a moment, then shows the modules there are now", async () => {
    let away = false;
    let modules = [entry("signage", "Signage")];
    const answers: Readonly<Record<string, () => unknown>> = {
      "/api/v1/dashboard/navigation": () => ({ groups: [], ungrouped: modules }),
      "/api/v1/dashboard/settings": () => ({ modules: [], sections: [] }),
      "/api/v1/installation/presentation": () => ({ logo: null, name: null, sidebar: "name" }),
      "/api/v1/principal": () => ({ kind: "authenticated", userId: "user-1" }),
    };
    const send = (async (input: RequestInfo | URL) => {
      if (away) return new Response("Bad gateway", { status: 502 });
      const answer = answers[new URL(String(input)).pathname];
      return answer === undefined
        ? Response.json({ code: "NOT_FOUND" }, { status: 404 })
        : Response.json(answer());
    }) as typeof fetch;
    const presence = createServerPresence(
      { apiBaseUrl: "https://dashboard.example.test", fetch: send },
      { lateMs: 40, lateUpdateMs: 400, retryMs: 4 },
    );
    await act(async () => {
      root.render(
        <HostApp
          config={presence.config}
          history={createMemoryHostHistory("/")}
          presence={presence}
        />,
      );
    });
    await until(() => expect(sidebar()).toContain("Signage"));
    expect(strip()).toBeUndefined();

    // Any request of the Dashboard's own finds out.
    away = true;
    await act(async () => {
      await presence.config.fetch?.("https://dashboard.example.test/api/v1/devices");
    });
    expect(strip()).toBe("Back in a moment");
    // What was open stays open.
    expect(sidebar()).toContain("Signage");
    await until(() => expect(strip()).toBe("Can’t reach the server. Still trying."));

    modules = [...modules, entry("announcements", "Announcements")];
    away = false;
    await until(() => expect(sidebar()).toContain("Announcements"));
    expect(strip()).toBeUndefined();
  });
});

describe("the Dashboard opened while the server starts again", () => {
  const PRINCIPAL = "/api/v1/principal";
  const NAVIGATION = "/api/v1/dashboard/navigation";
  const answers: Readonly<Record<string, unknown>> = {
    [NAVIGATION]: { groups: [], ungrouped: [entry("signage", "Signage")] },
    [PRINCIPAL]: { kind: "authenticated", userId: "user-1" },
    "/api/v1/dashboard/settings": { modules: [], sections: [] },
    "/api/v1/installation/presentation": { logo: null, name: null, sidebar: "name" },
  };
  const error = () => container.querySelector('[data-testid="host-error"]');
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  /** Opens it with a server that answers `missing` for these paths until it is `back`. */
  async function openWithout(
    paths: readonly string[],
    missing: (signal: AbortSignal | null | undefined) => Promise<Response>,
    presenceToo = false,
  ) {
    const server = { asked: 0, back: false };
    const send = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      if (pathname === PRINCIPAL) server.asked += 1;
      if (!server.back && paths.includes(pathname)) return missing(init?.signal);
      return pathname in answers
        ? Response.json(answers[pathname])
        : Response.json({ code: "NOT_FOUND" }, { status: 404 });
    });
    const config = {
      apiBaseUrl: "https://dashboard.example.test",
      fetch: send as unknown as typeof fetch,
    };
    const presence = presenceToo ? createServerPresence(config) : undefined;
    await act(async () => {
      root.render(
        <HostApp
          config={presence?.config ?? config}
          history={createMemoryHostHistory("/")}
          {...(presence === undefined ? {} : { presence })}
        />,
      );
    });
    return server;
  }
  const unreachable = async () => Promise.reject(new TypeError("network down"));
  const badGateway = async () => new Response("", { status: 502 });

  it("opens by itself once the server is back, and asks less often the longer that takes", async () => {
    const server = await openWithout([PRINCIPAL], unreachable);
    expect(error()?.textContent).toContain("Still trying.");
    await wait(60_000);
    const inTheFirstMinute = server.asked;
    expect(inTheFirstMinute).toBeGreaterThanOrEqual(5);
    expect(inTheFirstMinute).toBeLessThanOrEqual(9);
    await wait(60_000);
    expect(server.asked - inTheFirstMinute).toBeLessThanOrEqual(4);
    // It says one thing all that time, and the console one line.
    expect(error()).not.toBeNull();
    expect(consoleError).toHaveBeenCalledTimes(1);

    server.back = true;
    await wait(30_000);
    expect(error()).toBeNull();
    expect(sidebar()).toContain("Signage");
    // One that is open is not opened again.
    const { asked } = server;
    await wait(120_000);
    expect(server.asked).toBe(asked);
  });

  it("opens as soon as the server is seen to be back", async () => {
    const everything = [...Object.keys(answers)];
    const server = await openWithout(everything, badGateway, true);
    await wait(100_000);
    expect(error()).not.toBeNull();
    server.back = true;
    // Far sooner than the next try of its own would be.
    await wait(1_600);
    expect(sidebar()).toContain("Signage");
  });

  it("doesn't wait for an answer that never comes", async () => {
    const never = (signal: AbortSignal | null | undefined) =>
      new Promise<Response>((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    const server = await openWithout([NAVIGATION], never);
    await wait(29_000);
    expect(container.querySelector('[data-testid="host-loading"]')).not.toBeNull();
    await wait(1_500);
    expect(error()).not.toBeNull();
    server.back = true;
    await wait(2_500);
    expect(sidebar()).toContain("Signage");
  });

  it("asks for nothing more once the page is closed", async () => {
    const server = await openWithout([PRINCIPAL], unreachable);
    await act(async () => root.render(null));
    const { asked } = server;
    await wait(120_000);
    expect(server.asked).toBe(asked);
  });
});
