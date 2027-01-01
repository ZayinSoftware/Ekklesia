import { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AutosavedField, useAutosavedField } from "../src/browser/autosave-field.js";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory } from "../src/browser/host-history.js";
import { createServerReturn, ServerReturnContext } from "../src/browser/server-return.js";
import {
  FROM_ACCOUNT_HEADER,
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
 * what they typed stays, a change that got no answer is never called saved before that is known, only they send it
 * again, and only they reload the page.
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
  /** What was read of the settings after the server was back, and what happens right after it was. */
  let reads: number;
  let onRead: () => void;
  /** …and right after the server said who is signed in. */
  let onWho: () => void;
  let field: AutosavedField<string | null>;
  /** Until when the answer to a save is on its way. */
  let slow: Promise<void> | undefined;
  /** What the server doesn't take. */
  let refused: string | undefined;
  /** Whether whoever is signed in may save. */
  let owner: boolean;
  /** Whom each save was from that the server didn't take. */
  let denied: (string | null)[];
  /** What the shell was given to show, page or no page. */
  let adopted: (string | null)[];

  const gone = () => new Response("Bad gateway", { status: 502 });
  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(String(input));
    if (answers === "gone") {
      return gone();
    }
    if (pathname === ZONE && init?.method === "PUT") {
      // The owner gate: from whoever it says it is from, or not at all.
      const from = new Headers(init.headers).get(FROM_ACCOUNT_HEADER);
      if (from !== who || !owner) {
        denied.push(from);
        return Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
      }
      const body = JSON.parse(String(init.body));
      saves.push(body);
      if (body.revision !== stored.revision) {
        return Response.json({ code: "INSTALLATION_CHANGED" }, { status: 409 });
      }
      if (body.timeZone === refused) {
        await slow;
        return Response.json({ code: "INSTALLATION_TIME_ZONE_INVALID" }, { status: 400 });
      }
      stored = { revision: stored.revision + 1, timeZone: body.timeZone };
      const answer = Response.json(stored);
      if (answers === "keeps-it-and-goes") {
        answers = "gone";
        return gone();
      }
      await slow;
      return answer;
    } else if (pathname === ZONE) {
      reads += 1;
      const found = Response.json(stored);
      onRead();
      return found;
    }
    if (pathname === "/api/v1/principal") {
      const answer = Response.json({ kind: "authenticated", userId: who });
      onWho();
      return answer;
    }
    return Response.json(pathname === ZONE ? stored : {});
  };

  function Page(props: { readonly config: Parameters<typeof saveTimeZone>[0] }) {
    const [view, setView] = useState<TimeZoneSettings>({ revision: 1, timeZone: null });
    field = useAutosavedField<string | null, TimeZoneSettings>({
      action: "time-zone",
      adopt: (settings) => {
        adopted.push(settings.timeZone);
        setView(settings);
      },
      config: props.config,
      field: (settings) => ({ revision: settings.revision, value: settings.timeZone }),
      notify: (failure) => told.push(failure.title),
      read: () => readTimeZoneSettings(props.config),
      recover: () => undefined,
      request: `PUT ${ZONE}`,
      save: saveTimeZone,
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
    reads = 0;
    slow = undefined;
    refused = undefined;
    owner = true;
    denied = [];
    adopted = [];
    onRead = () => undefined;
    onWho = () => undefined;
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

  const NOT_SAVED = {
    copy: { text: "The server went away before this was saved.", title: "Not saved yet" },
    kind: "failed",
  };

  it("keeps the choice, and leaves it to the owner to send it again once the server is back", async () => {
    answers = "gone";
    await choose("America/Chicago");
    await pass(300_000);
    expect(field.value).toBe("America/Chicago");
    expect(field.status.kind).toBe("saving");
    expect(presence.changes.state()).toBe("trying");
    expect(saves).toEqual([]);
    await comesBack();
    await pass(60_000);
    expect(saves).toEqual([]);
    expect(field.value).toBe("America/Chicago");
    expect(field.status).toEqual(NOT_SAVED);
    expect(presence.changes.state()).toBe("none");
    await act(async () => field.retry());
    await pass(0);
    expect(saves).toEqual([{ revision: 1, timeZone: "America/Chicago" }]);
    expect(field.status).toEqual({ kind: "saved", revision: 2, undo: null });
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

  it("neither sends nor shows it to someone else", async () => {
    answers = "gone";
    await choose("America/Chicago");
    who = "u_other";
    await comesBack();
    await pass(60_000);
    expect(saves).toEqual([]);
    expect(reads).toBe(0);
    expect(field.value).toBeNull();
    expect(field.status.kind).toBe("idle");
    expect(told).toEqual([]);
    expect(presence.changes.state()).toBe("none");
  });

  it("does neither when someone else signs in while it finds out", async () => {
    answers = "gone";
    await choose("America/Chicago");
    // Kept or not, what is read by now was read for another person.
    stored = { revision: 2, timeZone: "America/Chicago" };
    onRead = () => {
      who = "u_other";
    };
    await comesBack();
    await pass(60_000);
    expect(reads).toBe(1);
    expect(saves).toEqual([]);
    expect(field.value).toBeNull();
    expect(field.status.kind).toBe("idle");
    expect(presence.changes.state()).toBe("none");
  });

  it("does nothing more once the page is left, at any point of finding out", async () => {
    answers = "gone";
    await choose("America/Chicago");
    expect(presence.changes.state()).toBe("trying");
    await act(async () => root.render(null));
    await pass(0);
    expect(presence.changes.state()).toBe("none");
    await comesBack();
    await pass(60_000);
    expect([reads, saves]).toEqual([0, []]);
  });

  it("does nothing with what it read when the page was left meanwhile", async () => {
    answers = "gone";
    await choose("America/Chicago");
    onRead = () => root.render(null);
    await comesBack();
    await pass(60_000);
    expect([reads, saves]).toEqual([1, []]);
    expect(presence.changes.state()).toBe("none");
  });

  it("tells whoever left the page before the server went away that it may not be saved", async () => {
    let end = (): void => undefined;
    const slow = createServerPresence(
      {
        apiBaseUrl,
        fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === "PUT") {
            await new Promise<void>((resolve) => {
              end = resolve;
            });
          }
          return gone();
        }) as typeof fetch,
      },
      TIMING,
    );
    await act(async () =>
      root.render(
        <ServerReturnContext.Provider value={createServerReturn(slow, "u_owner")}>
          <Page config={slow.config} />
        </ServerReturnContext.Provider>,
      ),
    );
    await choose("America/Chicago");
    await act(async () => root.render(null));
    await act(async () => end());
    expect(slow.changes.state()).toBe("unsaved");
  });

  it("leaves the newest of two choices to the owner, after what became of the first is known", async () => {
    answers = "keeps-it-and-goes";
    await choose("America/Chicago");
    await choose("America/Denver");
    await comesBack();
    await pass(60_000);
    expect(saves).toEqual([{ revision: 1, timeZone: "America/Chicago" }]);
    expect(field.value).toBe("America/Denver");
    expect(field.status).toEqual(NOT_SAVED);
    await act(async () => field.retry());
    await pass(0);
    expect(saves[1]).toEqual({ revision: 2, timeZone: "America/Denver" });
    expect(field.status).toMatchObject({ kind: "saved", undo: "America/Chicago" });
  });

  describe("with a second choice that waits for the first", () => {
    const FIRST = { revision: 1, timeZone: "America/Chicago" };
    const SECOND = { revision: 2, timeZone: "America/Denver" };
    let answerFirst: () => Promise<void>;
    const chooseBoth = async () => {
      let end = (): void => undefined;
      slow = new Promise((resolve) => {
        end = resolve;
      });
      answerFirst = async () => {
        slow = undefined;
        await act(async () => end());
        await pass(0);
      };
      await choose(FIRST.timeZone);
      await choose(SECOND.timeZone);
      expect(saves).toEqual([FIRST]);
    };
    const leave = () => act(async () => root.render(null));
    /** Away and back, seen by something else on the page. */
    const goAndComeBack = async () => {
      answers = "gone";
      await act(async () => {
        await presence.config.fetch?.(`${apiBaseUrl}/api/v1/devices`);
      });
      expect(presence.state()).toBe("away");
      await comesBack();
      expect(presence.state()).toBe("here");
    };

    it("sends it for the same person, also once the page is left", async () => {
      await chooseBoth();
      await leave();
      await answerFirst();
      expect(saves).toEqual([FIRST, SECOND]);
      expect(adopted).toEqual([FIRST.timeZone, SECOND.timeZone]);
      expect(presence.changes.state()).toBe("none");
    });

    it.each([
      ["with the page open", false],
      ["once the page is left", true],
    ])("neither sends nor shows any of it for someone else, %s", async (_, left) => {
      await chooseBoth();
      if (left) await leave();
      who = "u_other";
      await answerFirst();
      await pass(60_000);
      expect(saves).toEqual([FIRST]);
      expect(adopted).toEqual([]);
      expect(told).toEqual([]);
      expect(presence.changes.state()).toBe("none");
      if (!left) {
        expect(field.value).toBeNull();
        expect(field.status.kind).toBe("idle");
      }
    });

    it.each([
      ["with the page open", false, false],
      ["with the page open, after a refused first one", false, true],
      ["once the page is left", true, false],
      ["once the page is left, after a refused first one", true, true],
    ])("has the server refuse it when someone else signs in right after the last look, %s", async (_, left, first) => {
      if (first) refused = FIRST.timeZone;
      await chooseBoth();
      if (left) await leave();
      onWho = () => {
        who = "u_other";
      };
      await answerFirst();
      await pass(60_000);
      // It went out, for the one who picked it and for nobody else.
      expect(denied).toEqual(["u_owner"]);
      expect(saves).toEqual([FIRST]);
      expect(stored.timeZone).toBe(first ? null : FIRST.timeZone);
      expect(told).toEqual([]);
      if (!left) {
        expect(field.value).not.toBe(SECOND.timeZone);
        expect(field.status.kind).toBe("idle");
      }
    });

    it("keeps it with the server's words when the same person may no longer save", async () => {
      await chooseBoth();
      onWho = () => {
        owner = false;
      };
      await answerFirst();
      expect(denied).toEqual(["u_owner"]);
      expect(field.value).toBe(SECOND.timeZone);
      expect(field.status).toMatchObject({
        copy: { title: "Nothing was changed" },
        kind: "failed",
      });
    });

    it("goes on after a refused first one", async () => {
      refused = FIRST.timeZone;
      await chooseBoth();
      await answerFirst();
      expect(saves).toEqual([FIRST, { ...SECOND, revision: 1 }]);
      expect(field.status.kind).toBe("saved");
    });

    it("doesn't go on for someone else after a refused first one", async () => {
      refused = FIRST.timeZone;
      await chooseBoth();
      who = "u_other";
      await answerFirst();
      await pass(60_000);
      expect(saves).toEqual([FIRST]);
      expect(field.value).toBeNull();
      expect(field.status.kind).toBe("idle");
    });

    it("leaves it to the owner when the server was away meanwhile", async () => {
      await chooseBoth();
      await goAndComeBack();
      await answerFirst();
      await pass(60_000);
      expect(saves).toEqual([FIRST]);
      // The first is saved, and the server said so.
      expect(adopted).toEqual([FIRST.timeZone]);
      expect(field.value).toBe(SECOND.timeZone);
      expect(field.status).toEqual(NOT_SAVED);
      await act(async () => field.retry());
      await pass(0);
      expect(saves).toEqual([FIRST, SECOND]);
      expect(field.status).toMatchObject({ kind: "saved", revision: 3 });
    });

    it("leaves it to the owner when the server doesn't say who is signed in", async () => {
      await chooseBoth();
      onWho = () => {
        throw new TypeError("Failed to fetch");
      };
      await answerFirst();
      expect(saves).toEqual([FIRST]);
      expect(field.value).toBe(SECOND.timeZone);
      expect(field.status).toEqual(NOT_SAVED);
      // What was answered isn't shown to whoever that is.
      expect(adopted).toEqual([]);
      onWho = () => undefined;
      await act(async () => field.retry());
      await pass(0);
      expect(saves).toEqual([FIRST, SECOND]);
      expect(adopted).toEqual([SECOND.timeZone]);
      expect(field.status).toEqual({ kind: "saved", revision: 3, undo: FIRST.timeZone });
    });

    it("shows and sends none of it once the page is left and the server doesn't say who is signed in", async () => {
      await chooseBoth();
      await leave();
      onWho = () => {
        throw new TypeError("Failed to fetch");
      };
      await answerFirst();
      await pass(60_000);
      expect([saves, adopted]).toEqual([[FIRST], []]);
      expect(presence.changes.state()).toBe("unsaved");
    });

    it("tells whoever left the page that it may not be saved, when the server was away meanwhile", async () => {
      await chooseBoth();
      await leave();
      await goAndComeBack();
      await answerFirst();
      await pass(60_000);
      expect(saves).toEqual([FIRST]);
      expect(presence.changes.state()).toBe("unsaved");
    });
  });

  it("finds out as often as the server goes away", async () => {
    answers = "keeps-it-and-goes";
    await choose("America/Chicago");
    // Back, and away again before what is there was read.
    onWho = () => {
      answers = "gone";
      onWho = () => undefined;
    };
    await comesBack();
    expect(field.status.kind).toBe("saving");
    expect(presence.changes.state()).toBe("trying");
    await comesBack();
    expect(saves).toHaveLength(1);
    expect(field.status.kind).toBe("saved");
  });

  it("says that it isn't known when what is there can't be read", async () => {
    answers = "gone";
    await choose("America/Chicago");
    onRead = () => {
      throw new TypeError("Failed to fetch");
    };
    await comesBack();
    expect(field.value).toBe("America/Chicago");
    expect(field.status).toMatchObject({
      copy: { text: "The server went away before it said whether this was saved." },
      kind: "failed",
    });
    expect(presence.changes.state()).toBe("none");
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

describe("an owner", () => {
  it.each([
    ["who updates it", true],
    ["who has the page open while another one does", false],
  ])("%s keeps the whole Dashboard as it was, with what is typed in it, until they reload it", async (_, begins) => {
    const DIGEST = "d".repeat(64);
    const UPDATE = "/api/v1/platform-update";
    const ready = {
      available: true,
      blockedBy: [],
      completeAt: null,
      history: [],
      installed: "0.2.15",
      last: null,
      lookedAt: null,
      offer: {
        digest: DIGEST,
        migrations: 0,
        repository: "https://github.com/example-org/platform",
        seconds: 330,
        updates: [],
        without: [],
      },
      oldProxy: false,
      only: null,
      others: 0,
      plan: null,
      running: null,
      state: "ready",
      version: "0.2.16",
    };
    let server: "here" | "new" | "updating" = "here";
    const pages: Readonly<Record<string, () => unknown>> = {
      [UPDATE]: () =>
        server === "here"
          ? ready
          : { ...ready, installed: "0.2.16", offer: null, state: "current", version: null },
      "/api/v1/dashboard/navigation": () => ({ groups: [], ungrouped: [] }),
      "/api/v1/dashboard/settings": () => ({
        modules: [],
        sections: ["system"],
      }),
      "/api/v1/installation/presentation": () => ({ logo: null, name: null, sidebar: "name" }),
      "/api/v1/installation/settings/time-zone": () => ({ revision: 1, timeZone: null }),
      "/api/v1/installation/system": () => ({
        backupNow: { offered: false },
        backups: { lastSuccessAt: "2026-12-30T09:00:00Z", state: "backed-up" },
        certificates: { state: "ok", validUntil: "2027-03-01T00:00:00Z" },
        channel: "release",
        modules: [],
        setup: false,
        version: server === "here" ? "0.2.15" : "0.2.16",
      }),
      "/api/v1/principal": () => ({ kind: "authenticated", userId: "u_owner" }),
      "/api/v1/server-notice": () => ({ away: null, dashboard: server }),
    };
    const send = async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), apiBaseUrl);
      if (server === "updating") {
        return pathname === "/assets/ekklesia-waiting/now"
          ? new Response("", { headers: { "ekklesia-waiting": "updating installing" } })
          : new Response("", { headers: { "ekklesia-updating": "1" }, status: 503 });
      }
      if (init?.method === "POST") {
        server = "updating";
        return Response.json({ id: "r1" }, { status: 202 });
      }
      const page = pages[pathname];
      return page === undefined
        ? Response.json({ code: "NOT_FOUND" }, { status: 404 })
        : Response.json(page());
    };
    const reload = vi.fn();
    const ways = (["assign", "reload", "replace"] as const).map((way) =>
      vi.spyOn(window.location, way).mockImplementation(() => undefined),
    );
    const presence = createServerPresence({ apiBaseUrl, fetch: send as typeof fetch }, TIMING);
    await act(async () =>
      root.render(
        <HostApp
          config={presence.config}
          history={createMemoryHostHistory("/settings/system")}
          presence={presence}
          reload={reload}
        />,
      ),
    );
    await pass(1_000);
    // What another part of the Dashboard has, which nothing here knows of.
    const typed = document.createElement("textarea");
    container.querySelector('[data-testid="settings-section-system"]')?.append(typed);
    typed.value = "Potluck after the service";
    const card = () => container.querySelector('[data-testid="platform-update"]')?.textContent;
    expect(card()).toBe("Version 0.2.16 is readyUpdate");
    if (begins) {
      await press("platform-update-ask");
      await pass(100);
      await act(async () =>
        document.querySelector<HTMLElement>('[data-testid="platform-update-confirm"]')?.click(),
      );
    } else {
      server = "updating";
    }
    await pass(300_000);
    expect(card()).toBe("Updating to 0.2.16Installing");
    expect(words()).toBe("Back in a few minutes");
    server = "new";
    await pass(60_000);
    expect(card()).toBeUndefined();
    expect(container.querySelector('[data-testid="system-version"]')?.textContent).toContain(
      "0.2.16",
    );
    expect(words()).toBe("There’s a new version");
    expect(container.contains(typed) && typed.value).toBe("Potluck after the service");
    expect([reload, ...ways].flatMap(({ mock }) => mock.calls)).toEqual([]);
    await press("server-away-reload");
    expect(reload).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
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
    // The person saves again. That says nothing of the first one, which may be another.
    await save();
    expect(words()).toBe("Check your last changeIt may not be saved.");
    await press("server-away-checked");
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
    expect(words()).toBe("Back in a momentNot saved yet. Keep this page open.");
    await pass(1_500);
    // The one before it was never answered.
    expect(words()).toMatch(/^Check your last change/u);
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
