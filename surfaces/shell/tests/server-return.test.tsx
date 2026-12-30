import { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AutosavedField, useAutosavedField } from "../src/browser/autosave-field.js";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory } from "../src/browser/host-history.js";
import { createServerReturn, ServerReturnContext } from "../src/browser/server-return.js";
import {
  INSTALLATION_SETTINGS_PATHS,
  readTimeZoneSettings,
  saveTimeZone,
  type TimeZoneSettings,
} from "../src/installation-protocol.js";
import { createServerPresence } from "../src/server-presence.js";
import {
  CHURCH_GROUPS,
  CHURCH_MODULES,
  navigationPlatform,
} from "./support/navigation-platform.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * People who are working while the platform is updated (ADR 0152 §10): they are told before the Dashboard goes away,
 * what they typed stays, a change that got no answer is never called saved before that is known, it is sent again
 * only when that is the same as once and for the same person, and the page is reloaded only by them.
 */

const apiBaseUrl = "https://dashboard.example.test";
const TIMING = { lateMs: 60_000, lateUpdateMs: 600_000, retryMs: 1_000 };
const ZONE = INSTALLATION_SETTINGS_PATHS.timeZone;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  beginSteps();
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await endSteps(() => root.unmount());
  vi.useRealTimers();
  container.remove();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const line = () => container.querySelector('[data-testid="server-away"]');
const words = () => line()?.querySelector("p")?.textContent;
const press = (testId: string) =>
  act(async () => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click());

describe("a setting that saves by itself, when the server goes away", () => {
  /** The server: what it has stored, who is signed in, and whether it answers. */
  let stored: TimeZoneSettings;
  let who: string;
  let answers: "gone" | "here" | "keeps-it-and-goes";
  let saves: unknown[];
  /** What the page told the owner about a failure. */
  let told: string[];
  let field: AutosavedField<string | null>;

  const gone = () => new Response("Bad gateway", { status: 502 });
  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(String(input));
    if (answers === "gone") {
      return gone();
    }
    if (pathname === ZONE && init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      saves.push(body);
      if (body.revision !== stored.revision) {
        return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
      }
      stored = { revision: stored.revision + 1, timeZone: body.timeZone };
      if (answers === "keeps-it-and-goes") {
        answers = "gone";
        return gone();
      }
    }
    return Response.json(
      pathname === ZONE
        ? stored
        : pathname === "/api/v1/principal"
          ? { kind: "authenticated", userId: who }
          : {},
    );
  };

  function Page(props: { readonly config: Parameters<typeof saveTimeZone>[0] }) {
    const [view, setView] = useState<TimeZoneSettings>({ revision: 1, timeZone: null });
    field = useAutosavedField<string | null, TimeZoneSettings>({
      action: "time-zone",
      adopt: setView,
      field: (settings) => ({ revision: settings.revision, value: settings.timeZone }),
      notify: (failure) => told.push(failure.title),
      read: () => readTimeZoneSettings(props.config),
      recover: () => undefined,
      request: `PUT ${ZONE}`,
      save: (revision, value) => saveTimeZone(props.config, revision, value),
      view,
    });
    return null;
  }

  let presence: ReturnType<typeof createServerPresence>;
  beforeEach(async () => {
    stored = { revision: 1, timeZone: null };
    who = "u_owner";
    answers = "here";
    saves = [];
    told = [];
    presence = createServerPresence({ apiBaseUrl, fetch: send as unknown as typeof fetch }, TIMING);
    const { config } = presence;
    await act(async () =>
      root.render(
        <ServerReturnContext.Provider value={createServerReturn(presence, "u_owner")}>
          <Page config={config} />
        </ServerReturnContext.Provider>,
      ),
    );
  });
  const choose = async (value: string) => {
    await act(async () => field.choose(value));
    await pass(0);
  };
  const comesBack = async () => {
    answers = "here";
    await pass(TIMING.retryMs);
  };

  it("keeps the choice, and sends it again once the server is back: twice is the same as once", async () => {
    answers = "gone";
    await choose("America/Chicago");
    await pass(300_000);
    expect(field.value).toBe("America/Chicago");
    expect(field.status.kind).toBe("saving");
    expect(presence.changes.state()).toBe("trying");
    expect(saves).toEqual([]);
    await comesBack();
    expect(saves).toEqual([{ revision: 1, timeZone: "America/Chicago" }]);
    expect(field.status).toEqual({ kind: "saved", revision: 2, undo: null });
    expect(presence.changes.state()).toBe("saved");
    expect(told).toEqual([]);
  });

  it("doesn't send it again when it was kept and only the answer was lost", async () => {
    answers = "keeps-it-and-goes";
    await choose("America/Chicago");
    expect(field.status.kind).toBe("saving");
    await comesBack();
    expect(saves).toHaveLength(1);
    expect(field.status.kind).toBe("saved");
    expect(presence.changes.state()).toBe("saved");
  });

  it("never puts back what someone else changed meanwhile", async () => {
    answers = "gone";
    await choose("America/Chicago");
    stored = { revision: 2, timeZone: "America/Denver" };
    await comesBack();
    expect(saves).toEqual([]);
    expect(field.value).toBe("America/Denver");
    expect(told).toEqual(["The settings changed"]);
    expect(presence.changes.state()).toBe("none");
  });

  it("never sends it for someone else", async () => {
    answers = "gone";
    await choose("America/Chicago");
    who = "u_other";
    await comesBack();
    expect(saves).toEqual([]);
    expect(told).toEqual(["It isn't known whether the time zone was saved"]);
    expect(presence.changes.state()).toBe("none");
  });

  it("sends only the newest of two choices, after what became of the first is known", async () => {
    answers = "keeps-it-and-goes";
    await choose("America/Chicago");
    await choose("America/Denver");
    await comesBack();
    expect(saves).toEqual([
      { revision: 1, timeZone: "America/Chicago" },
      { revision: 2, timeZone: "America/Denver" },
    ]);
    expect(field.value).toBe("America/Denver");
    expect(field.status).toMatchObject({ kind: "saved", undo: null });
  });

  it("waits as often as the server goes away", async () => {
    answers = "gone";
    await choose("America/Chicago");
    answers = "keeps-it-and-goes";
    await pass(TIMING.retryMs);
    expect(field.status.kind).toBe("saving");
    await comesBack();
    expect(saves).toHaveLength(1);
    expect(field.status.kind).toBe("saved");
  });

  it("does nothing by itself when the server is there and an answer was only lost", async () => {
    const lost = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const here = createServerPresence({ apiBaseUrl, fetch: lost as typeof fetch }, TIMING);
    await act(async () =>
      root.render(
        <ServerReturnContext.Provider value={createServerReturn(here, "u_owner")}>
          <Page config={here.config} />
        </ServerReturnContext.Provider>,
      ),
    );
    await choose("America/Chicago");
    expect(lost).toHaveBeenCalledOnce();
    expect(told).toEqual(["It isn't known whether the time zone was saved"]);
  });
});

describe("the order of the navigation, when the server goes away", () => {
  const first = () =>
    container.querySelector('[data-testid="arrange-list-group:presentation"] li')?.textContent;
  const LAYOUT = "/api/v1/dashboard/navigation/layout";

  /** Moves Signage down on a server that does it, goes away before it answers, and is back a minute later. */
  const move = async (afterwards: (path: string) => Response | undefined = () => undefined) => {
    const platform = navigationPlatform({ groups: CHURCH_GROUPS, modules: CHURCH_MODULES });
    let server: "back" | "gone" | "here" = "here";
    const send = async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      if (server === "gone") return new Response("", { status: 503 });
      if (init?.method === "PUT") {
        await platform.fetch(input, init);
        server = "gone";
        return new Response("", { status: 502 });
      }
      if (pathname === "/api/v1/installation/presentation") {
        return Response.json({ logo: null, name: null, sidebar: "name" });
      }
      return (server === "back" ? afterwards(pathname) : undefined) ?? platform.fetch(input, init);
    };
    const presence = createServerPresence({ apiBaseUrl, fetch: send as typeof fetch }, TIMING);
    await act(async () =>
      root.render(
        <HostApp
          config={presence.config}
          history={createMemoryHostHistory("/settings/navigation")}
          presence={presence}
        />,
      ),
    );
    await pass(0);
    expect(first()).toContain("Signage");
    await press("move-signage");
    await press("move-signage-down");
    await pass(60_000);
    expect(first()).toContain("Signage");
    server = "back";
    await pass(TIMING.retryMs);
    return platform;
  };

  it("shows what was kept after all, and doesn't send it again", async () => {
    const platform = await move();
    expect(first()).toBeDefined();
    expect(first()).not.toContain("Signage");
    expect(container.textContent).not.toContain("couldn't be saved");
    expect(platform.writes()).toHaveLength(1);
  });

  it("keeps the page when it can't be read again", async () => {
    let asked = 0;
    await move((path) => {
      if (path !== LAYOUT) return undefined;
      asked += 1;
      return Response.json({ code: "DASHBOARD_READ_FAILED" }, { status: 500 });
    });
    expect(asked).toBe(1);
    expect(first()).toContain("Signage");
  });
});

describe("everyone who has the Dashboard open", () => {
  const EVENTS = `${apiBaseUrl}/api/v1/modules/calendar/events`;
  const reload = vi.fn();
  /** When the update begins, by the server's clock. */
  let begins: number | undefined;
  let build: string;
  let gone: boolean;
  /** Who is signed in in this browser. */
  let who: string | null;
  let asked: string[];
  let presence: ReturnType<typeof createServerPresence>;
  const history = () => createMemoryHostHistory("/");

  const open = async (at = history()) => {
    const pages: Readonly<Record<string, () => unknown>> = {
      "/api/v1/dashboard/navigation": () => ({ groups: [], ungrouped: [] }),
      "/api/v1/dashboard/settings": () => ({ modules: [], sections: [] }),
      "/api/v1/installation/presentation": () => ({ logo: null, name: null, sidebar: "name" }),
      "/api/v1/modules/calendar/events": () => ({}),
      "/api/v1/principal": () =>
        who === null ? { kind: "anonymous" } : { kind: "authenticated", userId: who },
      "/api/v1/server-notice": () => ({
        away:
          begins === undefined
            ? null
            : { inSeconds: Math.max(0, Math.round((begins - Date.now()) / 1_000)), seconds: 330 },
        dashboard: build,
      }),
    };
    const send = async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      asked.push(init?.method === "POST" ? `POST ${pathname}` : pathname);
      if (gone) return new Response("", { status: 503 });
      const page = pages[pathname];
      return page === undefined
        ? Response.json({ code: "NOT_FOUND" }, { status: 404 })
        : Response.json(page());
    };
    presence = createServerPresence({ apiBaseUrl, fetch: send as typeof fetch }, TIMING);
    await act(async () => {
      root.render(
        <HostApp config={presence.config} history={at} presence={presence} reload={reload} />,
      );
    });
    await pass(1_000);
    return at;
  };
  const save = () =>
    act(async () => {
      await presence.config.fetch?.(EVENTS, { body: "{}", method: "POST" });
    });
  const notices = () => asked.filter((path) => path === "/api/v1/server-notice").length;

  beforeEach(() => {
    begins = undefined;
    build = "one";
    gone = false;
    who = "u_member";
    asked = [];
    reload.mockClear();
  });

  it("is told before it goes away, keeps the page, and reloads it only by choice", async () => {
    await open();
    expect(line()).toBeNull();
    expect(notices()).toBe(1);
    begins = Date.now() + 150_000;
    await pass(30_000);
    expect(words()).toBe("The Dashboard goes away in 2 minutesFor about 6 minutes");
    await pass(65_000);
    expect(words()).toMatch(/^The Dashboard goes away in a minute/u);
    await pass(60_000);
    expect(words()).toMatch(/^The Dashboard goes away now/u);

    // It is asked for more often now, so nobody has to press anything to see that it went.
    gone = true;
    await pass(3_000);
    expect(words()).toBe("Back in a few minutes");
    const before = notices();
    await save();
    expect(words()).toBe("Back in a few minutesNot saved yet. Keep this page open.");
    await pass(300_000);
    // Nothing but whether it is back.
    expect(notices()).toBe(before);

    gone = false;
    begins = undefined;
    build = "two";
    await pass(1_500);
    expect(words()).toBe("Check your last changeIt may not be saved.");
    // The person saves again.
    await save();
    expect(words()).toBe("Back, and saved");
    await pass(6_000);
    expect(words()).toBe("There’s a new version");
    await pass(600_000);
    expect(reload).not.toHaveBeenCalled();
    await press("server-away-reload");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("says nothing afterwards when the update was undone and nothing was open", async () => {
    await open();
    begins = Date.now();
    await pass(30_000);
    gone = true;
    await pass(5_000);
    expect(words()).toBe("Back in a few minutes");
    gone = false;
    begins = undefined;
    await pass(5_000);
    expect(line()).toBeNull();
  });

  const saves = () => asked.filter((path) => path.startsWith("POST ")).length;

  it("sends no change while the server is away, and a page that tries again gets through after it", async () => {
    await open();
    gone = true;
    await save();
    expect(saves()).toBe(1);
    await save();
    await save();
    expect(saves()).toBe(1);
    // Before anyone has looked whether it is back: the first one to try finds out.
    gone = false;
    await save();
    expect(saves()).toBe(2);
    expect(words()).toBe("Back in a moment");
    await pass(1_500);
    expect(words()).toBe("Back, and saved");
    // Asked once who it is, not with every change.
    const before = asked.length;
    await save();
    expect(asked.slice(before)).toEqual(["POST /api/v1/modules/calendar/events"]);
  });

  it("never sends one for someone else, who sees their own Dashboard instead", async () => {
    await open();
    gone = true;
    await save();
    who = "u_other";
    gone = false;
    await save();
    expect(saves()).toBe(1);
    const before = asked.length;
    await pass(3_000);
    expect(saves()).toBe(1);
    // Everything was read anew, for them.
    expect(asked.slice(before)).toContain("/api/v1/dashboard/navigation");
    expect(line()).toBeNull();
    await save();
    expect(saves()).toBe(2);
  });

  it("leaves one that nobody is signed in for to the server, which refuses it", async () => {
    await open();
    gone = true;
    await save();
    gone = false;
    who = null;
    await save();
    expect(saves()).toBe(2);
  });

  it("stops asking to check once it was read, or the page was left", async () => {
    const at = await open();
    const once = async () => {
      gone = true;
      await save();
      gone = false;
      await pass(1_500);
      expect(words()).toMatch(/^Check your last change/u);
    };
    await once();
    await press("server-away-checked");
    expect(line()).toBeNull();
    await once();
    await act(async () => at.push("/account"));
    expect(line()).toBeNull();
  });
});
