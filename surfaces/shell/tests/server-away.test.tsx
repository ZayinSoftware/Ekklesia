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
      { lateMs: 40, retryMs: 4 },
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
