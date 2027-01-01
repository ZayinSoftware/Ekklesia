import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SystemSettingsPage } from "../src/browser/SystemSettingsPage.js";
import { createServerReturn, ServerReturnContext } from "../src/browser/server-return.js";
import { FROM_ACCOUNT_HEADER } from "../src/installation-protocol.js";
import type { PlatformUpdateView } from "../src/platform-update-protocol.js";
import { createServerPresence } from "../src/server-presence.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * Updating the platform on Settings → System (ADR 0152 §10, §11, §13): from what there is to how it went, against a
 * server that answers as the API does (`apps/api/src/platform-update-routes.ts`).
 */

const apiBaseUrl = "https://ekklesia.example.test";
const HERE = new Intl.DateTimeFormat().resolvedOptions().timeZone;
const CHURCH = "America/Chicago";
const NOW = new Date("2026-12-30T21:00:00Z");
const TONIGHT = "2026-12-31T09:00:00Z";
const PLAN = "a".repeat(32);
const DIGEST = "d".repeat(64);

const READY: PlatformUpdateView = {
  available: true,
  blockedBy: [],
  completeAt: "2026-12-30T09:10:00Z",
  history: [
    { at: "2026-12-20T09:00:00Z", from: "0.2.14", reason: null, result: "installed", to: "0.2.15" },
  ],
  installed: "0.2.15",
  last: null,
  lookedAt: "2026-12-30T09:10:00Z",
  offer: {
    digest: DIGEST,
    migrations: 2,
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
const PREPARING: PlatformUpdateView = { ...READY, offer: null, state: "preparing" };
const SYSTEM = {
  backupNow: { offered: false },
  backups: { lastSuccessAt: "2026-12-30T09:00:00Z", state: "backed-up" },
  certificates: { state: "ok", validUntil: "2027-03-01T00:00:00Z" },
  channel: "release",
  modules: [],
  setup: false,
  version: "0.2.15",
};
const planned = (at: string): PlatformUpdateView => ({
  ...READY,
  plan: { at, id: PLAN, version: "0.2.16" },
});

let container: HTMLDivElement;
let root: Root;

/** The server, as this test has it: what it tells, and what it was asked. */
let told: PlatformUpdateView | "away" | "denied" | "failing";
let zone: string | null;
/** Who is signed in: an owner, whoever it is. */
let who: string;
/** What the waiting page's own server says at this origin, while it is there. */
let waiting: string | undefined;
let asked: { readonly path: string; readonly body: unknown }[];
/** What the server does with a request, and what the API says to it: `undefined` is a refusal to answer. */
let onAsked: (path: string, body: Record<string, unknown>) => Response | undefined;
/** How a request ends. */
let outcome: { readonly state: string; readonly reason: string | null };
/** Until when an answer about the update is on its way. */
let slow: Promise<void> | undefined;

const accepted = (id = "r1") => Response.json({ id }, { status: 202 });
const refused = (code: string, status = 409) => Response.json({ code }, { status });

const serve = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const { pathname } = new URL(String(input), window.location.href);
  if (pathname === "/assets/ekklesia-waiting/now") {
    return waiting === undefined
      ? refused("NOT_FOUND", 404)
      : new Response("<section></section>", { headers: { "ekklesia-waiting": waiting } });
  }
  if (told === "away") {
    return new Response("<html></html>", { status: 502 });
  }
  // The owner gate: a change is taken only from whoever it says it is from.
  if (init?.method !== "GET" && new Headers(init?.headers).get(FROM_ACCOUNT_HEADER) !== who) {
    return refused("AUTHORIZATION_DENIED", 403);
  }
  const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
  const update = "/api/v1/platform-update";
  switch (pathname) {
    case "/api/v1/installation/system":
      return told === "denied" ? refused("AUTHORIZATION_DENIED", 403) : Response.json(SYSTEM);
    case "/api/v1/installation/settings/time-zone":
      if (init?.method === "PUT") {
        asked.push({ body, path: "time-zone" });
        zone = body.timeZone;
      }
      return Response.json({ revision: 3, timeZone: zone });
    case update: {
      const answer =
        told === "denied"
          ? refused("AUTHORIZATION_DENIED", 403)
          : told === "failing"
            ? refused("PLATFORM_UPDATE_READ_FAILED", 503)
            : Response.json(told);
      await slow;
      return answer;
    }
    case `${update}/requests/r1`:
      return Response.json({ at: TONIGHT, id: "r1", verb: "platform-now", ...outcome });
    default: {
      const path = pathname.slice(update.length + 1);
      asked.push({ body, path });
      const answer = onAsked(path, body);
      if (answer === undefined) {
        throw new TypeError("Failed to fetch");
      }
      return answer;
    }
  }
});
const config = { apiBaseUrl, fetch: serve as unknown as typeof fetch };
const serverReturn = createServerReturn(createServerPresence(config), "u_owner");
const onUpdatesChanged = vi.fn(async () => undefined);
const onTimeZone = vi.fn();
const timing = { askMs: 5, nearMs: 5, preparingMs: 5 };
const clock = vi.fn(() => NOW);
/** What a page goes elsewhere with. */
const LEAVING = ["assign", "reload", "replace"] as const;

beforeEach(() => {
  beginSteps();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  told = READY;
  zone = CHURCH;
  who = "u_owner";
  waiting = undefined;
  asked = [];
  onAsked = () => accepted();
  outcome = { reason: null, state: "done" };
  slow = undefined;
  vi.clearAllMocks();
  clock.mockImplementation(() => NOW);
  for (const way of LEAVING) vi.spyOn(window.location, way).mockImplementation(() => undefined);
});
afterEach(async () => {
  await endSteps(() => root.unmount());
  vi.useRealTimers();
  container.remove();
  // No page ever reloads by itself or goes elsewhere (ADR 0152 §10), whatever the server does.
  const gone = LEAVING.filter((way) => vi.mocked(window.location[way]).mock.calls.length > 0);
  vi.restoreAllMocks();
  expect(gone).toEqual([]);
});

const query = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
function required(testId: string): HTMLElement {
  const element = query(testId);
  if (element === null) throw new Error(`Missing ${testId}`);
  return element;
}
const card = () => query("platform-update")?.textContent;
/**
 * Time passes only here. By the real clock a page that reads every few milliseconds reads again while it is
 * still being drawn on a busy machine, and `act` never ends.
 */
const pause = (ms = 5) => act(() => vi.advanceTimersByTimeAsync(ms));
/** What is on the page changes between two steps, never within one. */
async function until(check: () => void): Promise<void> {
  for (let looks = 1; ; looks++) {
    await pause();
    try {
      check();
      return;
    } catch (error) {
      if (looks === 400) throw error;
    }
  }
}
const press = (testId: string) => act(async () => required(testId).click());
/** What the shell gives the page, and is told by it. */
const paint = (timeZone: string | null | undefined, revision = 0) => {
  onTimeZone.mockImplementation((chosen: string | null) => {
    if (chosen !== timeZone) {
      void paint(chosen, revision);
    }
  });
  return act(async () => {
    root.render(
      <ServerReturnContext.Provider value={serverReturn}>
        <SystemSettingsPage
          back={{ href: "/settings", label: "Back to Settings", onBack: () => undefined }}
          config={config}
          now={clock}
          onTimeZone={onTimeZone}
          onUpdatesChanged={onUpdatesChanged}
          revision={revision}
          timeZone={timeZone}
          timing={timing}
        />
      </ServerReturnContext.Provider>,
    );
  });
};
async function open(timeZone: string | null | undefined = CHURCH): Promise<void> {
  await paint(timeZone);
  await until(() => expect(query("system-version")).not.toBeNull());
}
async function openDialog(timeZone: string | null | undefined = CHURCH): Promise<void> {
  await open(timeZone);
  await until(() => expect(query("platform-update-ask")).not.toBeNull());
  await press("platform-update-ask");
}
const choose = (when: "now" | "tonight") =>
  act(async () =>
    required(`platform-update-when-${when}`).querySelector<HTMLInputElement>("input")?.click(),
  );

describe("what there is", () => {
  it("is one card, when the server looked, and what there was", async () => {
    await open();
    await until(() => expect(card()).toBe("Version 0.2.16 is readyUpdate"));
    expect(required("platform-update-looked").textContent).toMatch(/^Checked for updates /u);
    await press("platform-update-open-history");
    expect(required("platform-update-history").textContent).toContain("0.2.15");
    expect(required("platform-update-history").textContent).toContain("Installed");
    expect(query("platform-update-old-proxy")).toBeNull();
    await press("platform-update-history-close");
    expect(query("platform-update-history")).toBeNull();
  });

  it("is nothing where this server can't be updated from here, and nothing to anyone but an owner", async () => {
    told = {
      ...READY,
      available: false,
      completeAt: null,
      history: [],
      installed: null,
      lookedAt: null,
      offer: null,
      state: "current",
      version: null,
    };
    await open();
    await until(() => expect(serve).toHaveBeenCalled());
    expect(card()).toBeUndefined();
    expect(query("platform-update-looked")).toBeNull();
    expect(query("platform-update-open-history")).toBeNull();
  });

  it("doesn't take the rest of the page with it when it can't be read", async () => {
    told = "failing";
    await open();
    await until(() => expect(query("platform-update-unread")).not.toBeNull());
    expect(required("system-version-status").textContent).toBe("0.2.15");
    told = READY;
    await press("platform-update-retry");
    await until(() => expect(card()).toContain("is ready"));
  });

  it("follows one that is got ready, without anybody pressing anything", async () => {
    told = PREPARING;
    await open();
    await until(() => expect(card()).toBe("Version 0.2.16 is availableGetting it ready"));
    told = READY;
    await until(() => expect(card()).toBe("Version 0.2.16 is readyUpdate"));
    // The navigation has a count for it now.
    expect(onUpdatesChanged).toHaveBeenCalled();
  });

  it("says that a part of the last update is still the old one", async () => {
    told = { ...READY, oldProxy: true };
    await open();
    await until(() => expect(query("platform-update-open-history")).not.toBeNull());
    await press("platform-update-open-history");
    expect(required("platform-update-old-proxy").textContent).toMatch(/still the old one/u);
  });
});

describe("with the modules", () => {
  const ONLY = "0".repeat(64);
  const OFFER = READY.offer as NonNullable<typeof READY.offer>;
  /** As the server says it. */
  const WITH_MODULES = {
    ...READY,
    offer: {
      ...OFFER,
      updates: [
        {
          icon: "calendar",
          id: "calendar",
          name: "Calendar",
          newAccess: [],
          repository: "https://github.com/example-org/calendar",
          sha256: "2".repeat(64),
          version: "0.2.0",
        },
        {
          id: "signage",
          name: "Signage",
          newAccess: [
            { kind: "names" },
            { kind: "module", module: "calendar", name: "Calendar", required: false },
            {
              kind: "service",
              name: "Example Video",
              purpose: "Shows the videos you choose.",
              service: "video",
            },
          ],
          repository: "https://github.com/example-org/signage",
          sha256: "5".repeat(64),
          version: "0.5.0",
        },
      ],
    },
    only: { digest: ONLY, migrations: 1, seconds: 90 },
  } as unknown as PlatformUpdateView;
  const SIGNAGE_LEFT = { id: "signage", name: "Signage", screens: true };
  const without = (
    ...modules: NonNullable<PlatformUpdateView["offer"]>["without"]
  ): PlatformUpdateView => ({ ...READY, offer: { ...OFFER, without: modules } });
  const openAll = async () => {
    told = WITH_MODULES;
    await open();
    await until(() =>
      expect(card()).toBe("Version 0.2.16 is readyWith updates for Calendar and SignageUpdate all"),
    );
    await press("platform-update-ask");
  };

  it("updates all of them at once, and says what each one can do that it couldn’t", async () => {
    await openAll();
    const dialog = required("platform-update-dialog");
    expect(dialog.querySelector("h2")?.textContent).toBe("Update all?");
    const [platform, ...modules] = required("platform-update-everything").querySelectorAll("li");
    expect(platform?.textContent).toContain("Version 0.2.16");
    expect(modules.map((module) => module.textContent)).toEqual([
      expect.stringContaining("Calendar 0.2.0"),
      expect.stringMatching(
        /^Signage 0\.5\.0.*NewRead people’s names.*NewWork with Calendar.*NewConnect to Example Video: Shows the videos you choose\.$/u,
      ),
    ]);
    expect(modules[1]?.querySelector("a")?.getAttribute("href")).toBe(
      "https://github.com/example-org/signage/releases/tag/v0.5.0",
    );
    expect(required("platform-update-no-way-back").textContent).toBe(
      "You can’t go back to the old versions after this.",
    );
    expect(required("platform-update-details").textContent).toContain(
      `Signage package${"5".repeat(64)}`,
    );
    await press("platform-update-confirm");
    expect(asked).toEqual([{ body: { at: null, digest: DIGEST, notice: false }, path: "plan" }]);
  });

  it("updates nothing but itself when that is what somebody wants, also tonight", async () => {
    await openAll();
    expect(required("platform-update-only").textContent).toBe("Only 0.2.16");
    await choose("tonight");
    await press("platform-update-only");
    await press("platform-update-confirm");
    expect(asked).toEqual([{ body: { at: TONIGHT, digest: ONLY, notice: false }, path: "plan" }]);
  });

  it("shows of either choice what that one does, before it can be approved", async () => {
    await openAll();
    const shown = () => {
      const text = (id: string) => required(id).textContent ?? "";
      return {
        away: text("platform-update-away"),
        back: text("platform-update-no-way-back"),
        changes: /Database changes(\d+)/u.exec(text("platform-update-details"))?.[1],
        does: text("platform-update-confirm"),
        modules: /Calendar|Signage/u.test(required("platform-update-dialog").textContent ?? ""),
        other: text("platform-update-only"),
        title: required("platform-update-dialog").querySelector("h2")?.textContent,
      };
    };
    const all = {
      away: "The Dashboard will be away for about 6 minutes.",
      back: "You can’t go back to the old versions after this.",
      changes: "2",
      does: "Update all",
      modules: true,
      other: "Only 0.2.16",
      title: "Update all?",
    };
    expect(shown()).toEqual(all);
    await press("platform-update-only");
    expect(asked).toEqual([]);
    expect(shown()).toEqual({
      away: "The Dashboard will be away for about 2 minutes.",
      back: "You can’t go back to 0.2.15 after this update.",
      changes: "1",
      does: "Update",
      modules: false,
      other: "Update all",
      title: "Update to 0.2.16?",
    });
    await press("platform-update-only");
    expect(shown()).toEqual(all);
    await press("platform-update-confirm");
    expect(asked).toEqual([{ body: { at: null, digest: DIGEST, notice: false }, path: "plan" }]);
  });

  it("offers no such choice when a module works only with its own update", async () => {
    told = { ...WITH_MODULES, only: null };
    await openDialog();
    expect(query("platform-update-only")).toBeNull();
    expect(required("platform-update-confirm").textContent).toBe("Update all");
  });

  it("says to wait before it leaves a module behind, and asks for the time only then", async () => {
    told = without(SIGNAGE_LEFT);
    await open();
    await until(() =>
      expect(card()).toBe(
        "Version 0.2.16 is availableSignage doesn’t work with it yetUpdate anyway",
      ),
    );
    await press("platform-update-warn");
    const warning = required("platform-update-warning");
    expect(warning.querySelector("h2")?.textContent).toBe("Update without Signage?");
    expect(warning.textContent).toContain("Better waitSignage doesn’t work with 0.2.16 yet.");
    expect(warning.textContent).toContain("Signage turns off until it has its own update.");
    expect(required("platform-update-warning-screens").textContent).toBe(
      "Your screens stop showing it.",
    );
    expect(warning.textContent).toContain("Nothing in it is lost.");
    expect(query("platform-update-dialog")).toBeNull();
    await press("platform-update-wait");
    expect(query("platform-update-warning")).toBeNull();
    expect(asked).toEqual([]);
    await press("platform-update-warn");
    await press("platform-update-anyway");
    expect(query("platform-update-warning")).toBeNull();
    const dialog = required("platform-update-dialog");
    expect(dialog.querySelector("h2")?.textContent).toBe("Update without Signage?");
    expect(dialog.textContent).toContain("Signage doesn’t work with 0.2.16 yet.");
    expect(asked).toEqual([]);
    await press("platform-update-confirm");
    expect(asked).toEqual([{ body: { at: null, digest: DIGEST, notice: false }, path: "plan" }]);
  });

  it("names every module that turns off, and only what shows on screens as gone from them", async () => {
    told = without(SIGNAGE_LEFT, { id: "calendar", name: "Calendar", screens: false });
    await open();
    await until(() => expect(card()).toContain("Signage and Calendar don’t work with it yet"));
    await press("platform-update-warn");
    const { textContent } = required("platform-update-warning");
    expect(textContent).toContain("Update without Signage and Calendar?");
    expect(textContent).toContain(
      "Signage and Calendar turn off until they have their own updates.",
    );
    expect(textContent).toContain("Your screens stop showing Signage.");
    expect(textContent).toContain("Nothing in them is lost.");
    told = without({ id: "calendar", name: "Calendar", screens: false });
    await press("platform-update-wait");
    await paint(CHURCH, 1);
    await until(() => expect(card()).toContain("Calendar doesn’t work with it yet"));
    await press("platform-update-warn");
    expect(query("platform-update-warning-screens")).toBeNull();
  });

  const CHANGED = "There’s a newer one now. Look again.";
  const NEWER = "e".repeat(64);
  const ALSO = "7".repeat(64);
  const newer = (view: PlatformUpdateView): PlatformUpdateView => ({
    ...view,
    offer: { ...(view.offer as NonNullable<PlatformUpdateView["offer"]>), digest: NEWER },
  });

  it.each([
    ["what all of it is", newer(WITH_MODULES), [NEWER, ONLY]],
    [
      "only what one alone would be",
      {
        ...WITH_MODULES,
        only: { ...(WITH_MODULES.only as NonNullable<typeof WITH_MODULES.only>), digest: ALSO },
      },
      [DIGEST, ALSO],
    ],
  ])("approves neither once %s has changed", async (_, view, [all, only]) => {
    await open();
    told = WITH_MODULES;
    await paint(CHURCH, 1);
    await until(() => expect(card()).toMatch(/Update all$/u));
    told = view;
    await press("platform-update-ask");
    await until(() => expect(required("platform-update-problem").textContent).toBe(CHANGED));
    expect(query("platform-update-confirm")).toBeNull();
    expect(query("platform-update-only")).toBeNull();
    onAsked = () => refused("TOO_SOON");
    await press("platform-update-look-anew");
    await press("platform-update-confirm");
    await until(() => expect(asked).toHaveLength(1));
    await press("platform-update-only");
    await press("platform-update-confirm");
    await until(() => expect(asked).toHaveLength(2));
    expect(asked.map(({ body }) => (body as { digest: string }).digest)).toEqual([all, only]);
  });

  it("goes on from its warning only with what the warning was about", async () => {
    told = without(SIGNAGE_LEFT);
    await open();
    await until(() => expect(card()).toMatch(/Update anyway$/u));
    // Calendar would turn off as well by now.
    told = newer(without(SIGNAGE_LEFT, { id: "calendar", name: "Calendar", screens: false }));
    await press("platform-update-warn");
    await until(() => expect(required("platform-update-problem").textContent).toBe(CHANGED));
    const title = () => required("platform-update-warning").querySelector("h2")?.textContent;
    expect(title()).toBe("Update without Signage?");
    expect(query("platform-update-anyway")).toBeNull();
    await press("platform-update-look-anew");
    expect(title()).toBe("Update without Signage and Calendar?");
    await press("platform-update-anyway");
    expect(required("platform-update-dialog").querySelector("h2")?.textContent).toBe(
      "Update without Signage and Calendar?",
    );
    await press("platform-update-confirm");
    await until(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.body).toMatchObject({ digest: NEWER });
  });

  it("warns first when what takes its place would leave a module behind", async () => {
    told = WITH_MODULES;
    await openAll();
    told = newer(without(SIGNAGE_LEFT));
    await paint(CHURCH, 1);
    await until(() => expect(query("platform-update-look-anew")).not.toBeNull());
    await press("platform-update-look-anew");
    expect(query("platform-update-dialog")).toBeNull();
    expect(required("platform-update-warning").textContent).toContain("Better wait");
    expect(asked).toEqual([]);
  });

  it("warns also when it is tried again", async () => {
    told = {
      ...without(SIGNAGE_LEFT),
      last: {
        at: "2026-12-30T20:50:00Z",
        modules: [],
        reason: "TIME",
        result: "undone",
        version: "0.2.16",
      },
    };
    await open();
    await until(() => expect(card()).toMatch(/^The update didn’t work.*Update anyway$/u));
    await press("platform-update-warn");
    expect(query("platform-update-warning")).not.toBeNull();
  });
});

describe("looking again", () => {
  it("asks the server, and shows what it found", async () => {
    told = { ...READY, offer: null, state: "current", version: null };
    await open();
    await until(() => expect(query("platform-update-look-again")).not.toBeNull());
    onAsked = () => {
      told = READY;
      return accepted();
    };
    await press("platform-update-look-again");
    await until(() => expect(card()).toBe("Version 0.2.16 is readyUpdate"));
    expect(asked).toEqual([{ body: {}, path: "look" }]);
    expect(required("platform-update-look-again").textContent).toBe("Check again");
  });

  it("says so when it is too soon after one that didn't work", async () => {
    told = {
      ...READY,
      last: {
        at: "2026-12-30T20:50:00Z",
        modules: [],
        reason: "TIME",
        result: "undone",
        version: "0.2.16",
      },
      offer: null,
      state: "available",
    };
    outcome = { reason: "TOO_SOON", state: "failed" };
    await open();
    await until(() => expect(card()).toMatch(/^The update didn’t work.*Try again$/u));
    await press("platform-update-look");
    await until(() =>
      expect(required("platform-update-text").textContent).toBe(
        "Try again in an hour. The last try was only just undone.",
      ),
    );
  });

  it.each([
    ["not a failed one while it is under way, whoever began it", 9, /^Checked for updates /u],
    ["a failed one after ten minutes", 11, /^Couldn’t check for updates/u],
  ])("calls a look that found nothing yet %s", async (_, minutes, says) => {
    const ago = (count: number) => new Date(NOW.getTime() - count * 60_000).toISOString();
    told = { ...READY, completeAt: ago(600), lookedAt: ago(minutes) };
    await open();
    await until(() => expect(required("platform-update-looked").textContent).toMatch(says));
  });

  it("says that it couldn't", async () => {
    await open();
    await until(() => expect(query("platform-update-look-again")).not.toBeNull());
    onAsked = () => refused("PLATFORM_UPDATE_REQUEST_FAILED", 503);
    await press("platform-update-look-again");
    await until(() =>
      expect(required("platform-update-looked").textContent).toMatch(
        /^Couldn’t check for updates/u,
      ),
    );
  });
});

describe("now", () => {
  it("says how long, what can't be undone, and who else is there, before anything is asked", async () => {
    told = { ...READY, others: 3 };
    await openDialog();
    const dialog = required("platform-update-dialog");
    expect(dialog.querySelector("h2")?.textContent).toBe("Update to 0.2.16?");
    expect(required("module-change-news").getAttribute("href")).toBe(
      "https://github.com/example-org/platform/releases/tag/v0.2.16",
    );
    expect(required("platform-update-away").textContent).toBe(
      "The Dashboard will be away for about 6 minutes.",
    );
    expect(required("platform-update-others").textContent).toBe(
      "3 others are using it. They get 2 minutes to finish.",
    );
    expect(required("platform-update-no-way-back").textContent).toBe(
      "You can’t go back to 0.2.15 after this update.",
    );
    // Who else is there now says nothing about tonight.
    await choose("tonight");
    expect(query("platform-update-others")).toBeNull();
    await press("platform-update-close");
    expect(query("platform-update-dialog")).toBeNull();
    expect(asked).toEqual([]);
  });

  it("gives the others two minutes, in which it can be taken back", async () => {
    told = { ...READY, others: 1 };
    onAsked = (path) => {
      told = path === "cancel" ? READY : planned("2026-12-30T21:02:00Z");
      return accepted();
    };
    await openDialog();
    await press("platform-update-confirm");
    await until(() => expect(card()).toBe("Version 0.2.16In 2 minutesCancel"));
    expect(query("platform-update-dialog")).toBeNull();
    expect(asked).toEqual([{ body: { at: null, digest: DIGEST, notice: true }, path: "plan" }]);
    await press("platform-update-cancel");
    await until(() => expect(card()).toBe("Version 0.2.16 is readyUpdate"));
    expect(asked[1]).toEqual({ body: { id: PLAN }, path: "cancel" });
    expect(onUpdatesChanged).toHaveBeenCalled();
  });

  it("stays where it is for whoever began it, says how far it is, and then how it went", async () => {
    onAsked = () => {
      told = "away";
      return accepted();
    };
    await openDialog();
    await press("platform-update-confirm");
    expect(asked[0]?.body).toEqual({ at: null, digest: DIGEST, notice: false });
    // The server went off to do it before it could say so.
    await until(() => expect(card()).toBe("Updating to 0.2.16"));
    for (const [says, shows] of [
      ["updating backup", "Updating to 0.2.16Making a backup"],
      ["updating installing", "Updating to 0.2.16Installing"],
      ["updating something-new", "Updating to 0.2.16"],
      ["undoing putting-back", "Putting the old version back"],
      ["undoing checking", "Putting the old version backChecking"],
      [
        "stuck",
        "The server needs helpThe last update didn’t work. Ask the person who looks after it.",
      ],
      ["undone", "Back in a moment"],
    ] as const) {
      waiting = says;
      await until(() => expect(card()).toBe(shows));
    }
    // For a moment neither of the two answers.
    waiting = undefined;
    await pause(60);
    expect(card()).toBe("Back in a moment");
    told = {
      ...READY,
      last: {
        at: "2026-12-30T21:00:40Z",
        modules: [],
        reason: "TIME",
        result: "undone",
        version: "0.2.16",
      },
      offer: null,
      state: "available",
    };
    await until(() => expect(card()).toMatch(/^The update didn’t work/u));
  });

  it("shows how it went when nothing said how far it was", async () => {
    onAsked = () => {
      told = "away";
      return accepted();
    };
    await openDialog();
    await press("platform-update-confirm");
    await until(() => expect(card()).toBe("Updating to 0.2.16"));
    told = {
      ...READY,
      last: {
        at: "2026-12-30T21:00:40Z",
        modules: [],
        reason: "TIME",
        result: "undone",
        version: "0.2.16",
      },
      offer: null,
      state: "available",
    };
    await until(() => expect(card()).toMatch(/^The update didn’t work/u));
  });

  it("says as much to an owner who only has the page open", async () => {
    told = planned("2026-12-30T21:01:00Z");
    await open();
    await until(() => expect(card()).toBe("Version 0.2.16In a minuteCancel"));
    told = "away";
    waiting = "updating checking";
    await until(() => expect(card()).toBe("Updating to 0.2.16Checking"));
    // Back, it reads what there is.
    told = { ...READY, installed: "0.2.16", offer: null, state: "current", version: null };
    await paint(CHURCH, 1);
    await until(() => expect(card()).toBeUndefined());
  });
});

describe("tonight", () => {
  it("is 3 AM in the church's time zone, planned for exactly that moment", async () => {
    onAsked = () => {
      told = planned(TONIGHT);
      return accepted();
    };
    await openDialog();
    expect(required("platform-update-when-tonight").textContent).toBe("Tonight at 3 AM");
    await choose("tonight");
    expect(query("platform-update-zone")).toBeNull();
    await press("platform-update-confirm");
    await until(() => expect(card()).toMatch(/^Version 0\.2\.16Tonight at 3 AM.*Cancel$/u));
    expect(asked).toEqual([{ body: { at: TONIGHT, digest: DIGEST, notice: false }, path: "plan" }]);
    expect(required("platform-update-look-again").hasAttribute("disabled")).toBe(true);
  });

  it("asks for the time zone right there when the church has none, and saves it first", async () => {
    zone = null;
    onAsked = () => {
      told = planned(TONIGHT);
      return accepted();
    };
    await openDialog(null);
    expect(query("platform-update-zone")).toBeNull();
    await choose("tonight");
    await press("platform-update-zone");
    const search = required("time-zone-search") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "chicago",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("time-zone-choice");
    // Back where it was, with nothing asked of the server yet.
    expect(required("platform-update-zone").textContent).toBe("Chicago");
    expect(asked).toEqual([]);
    await press("platform-update-confirm");
    await until(() => expect(card()).toMatch(/Tonight at 3 AM/u));
    expect(asked).toEqual([
      { body: { revision: 3, timeZone: CHURCH }, path: "time-zone" },
      { body: { at: TONIGHT, digest: DIGEST, notice: false }, path: "plan" },
    ]);
    expect(onTimeZone).toHaveBeenLastCalledWith(CHURCH);
  });

  it("plans nothing by a time zone that isn't the church's", async () => {
    zone = null;
    await openDialog(null);
    await choose("tonight");
    await press("platform-update-zone");
    await press("time-zone-choice");
    // Someone else chose another one since this page was opened.
    zone = "Asia/Kathmandu";
    await press("platform-update-confirm");
    await until(() =>
      expect(required("platform-update-problem").textContent).toMatch(/meanwhile/u),
    );
    expect(asked).toEqual([]);
    expect(onTimeZone).toHaveBeenLastCalledWith("Asia/Kathmandu");
    await until(() => expect(query("platform-update-there")).not.toBeNull());
    expect(query("platform-update-zone")).toBeNull();
    expect(required("platform-update-there").textContent).toBe(
      HERE === "Asia/Kathmandu" ? "" : "That’s 3 AM in Kathmandu.",
    );
  });
});

describe("what is asked for", () => {
  const OTHER = "e".repeat(64);
  const other = (version: string): PlatformUpdateView => ({
    ...READY,
    offer: { ...(READY.offer as NonNullable<typeof READY.offer>), digest: OTHER, migrations: 5 },
    version,
  });
  const details = () => required("platform-update-details").textContent;
  const title = () => required("platform-update-dialog").querySelector("h2")?.textContent;
  const digests = () => asked.map(({ body }) => (body as { digest: string }).digest);

  it.each([
    ["another version", "0.2.17"],
    ["the same version, with something else in it", "0.2.16"],
  ])("is never %s, which came while the window was open", async (_, version) => {
    await open();
    await until(() => expect(query("platform-update-ask")).not.toBeNull());
    // The window reads what there is as it opens, and by then it is another offer.
    told = other(version);
    await press("platform-update-ask");
    await until(() =>
      expect(required("platform-update-problem").textContent).toBe(
        "There’s a newer one now. Look again.",
      ),
    );
    // What was shown stays, and there is nothing to approve it with.
    expect(title()).toBe("Update to 0.2.16?");
    expect(details()).toMatch(/Database changes2/u);
    expect(query("platform-update-confirm")).toBeNull();
    await press("platform-update-look-anew");
    expect(title()).toBe(`Update to ${version}?`);
    expect(details()).toMatch(/Database changes5/u);
    expect(query("platform-update-problem")).toBeNull();
    expect(asked).toEqual([]);
    await press("platform-update-confirm");
    await until(() => expect(asked).toHaveLength(1));
    expect(digests()).toEqual([OTHER]);
  });

  it("is what was shown when it changes right after, which the server then refuses", async () => {
    onAsked = () => {
      told = other("0.2.17");
      return refused("OFFER_CHANGED");
    };
    await openDialog();
    await press("platform-update-confirm");
    await until(() => expect(query("platform-update-look-anew")).not.toBeNull());
    expect(digests()).toEqual([DIGEST]);
    expect(title()).toBe("Update to 0.2.16?");
    onAsked = () => accepted();
    await press("platform-update-look-anew");
    expect(title()).toBe("Update to 0.2.17?");
    await press("platform-update-confirm");
    await until(() => expect(digests()).toEqual([DIGEST, OTHER]));
  });

  it("is nothing any more once there is no offer", async () => {
    await open();
    await until(() => expect(query("platform-update-ask")).not.toBeNull());
    told = { ...READY, offer: null, state: "available" };
    await press("platform-update-ask");
    await until(() => expect(query("platform-update-dialog")).toBeNull());
    // Nor does it come back by itself with the next one.
    told = other("0.2.17");
    await paint(CHURCH, 1);
    await until(() => expect(card()).toBe("Version 0.2.17 is readyUpdate"));
    expect(query("platform-update-dialog")).toBeNull();
  });

  it("is never another night than the one that was shown", async () => {
    // A quarter to three in the church's time zone, and a few seconds before it.
    clock.mockImplementation(() => new Date("2026-12-31T08:44:55Z"));
    await openDialog();
    const night = () => required("platform-update-when-tonight").textContent;
    expect(night()).toBe("Tonight at 3 AM");
    await choose("tonight");
    clock.mockImplementation(() => new Date("2026-12-31T08:45:05Z"));
    // Whatever else is read or drawn meanwhile.
    await paint(CHURCH, 1);
    await pause(30);
    expect(night()).toBe("Tonight at 3 AM");
    await press("platform-update-confirm");
    expect(asked).toEqual([]);
    expect(required("platform-update-problem").textContent).toBe(
      "That moment has passed. Choose again.",
    );
    expect(night()).toMatch(/^Friday at 3 AM/u);
    await press("platform-update-confirm");
    await until(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.body).toMatchObject({ at: "2027-01-01T09:00:00Z" });
  });

  it("is the night that was shown, though it takes a while to save the time zone first", async () => {
    zone = null;
    clock.mockImplementation(() => new Date("2026-12-31T08:44:55Z"));
    await openDialog(null);
    await choose("tonight");
    await press("platform-update-zone");
    const search = required("time-zone-search") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "chicago",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("time-zone-choice");
    onTimeZone.mockImplementation(() => {
      clock.mockImplementation(() => new Date("2026-12-31T08:45:05Z"));
    });
    await press("platform-update-confirm");
    await until(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.body).toMatchObject({ at: TONIGHT });
  });

  it("isn't planned in the name of another owner who signs in while the time zone is saved", async () => {
    zone = null;
    await openDialog(null);
    await choose("tonight");
    await press("platform-update-zone");
    await press("time-zone-choice");
    onTimeZone.mockImplementation(() => {
      who = "u_other";
    });
    await press("platform-update-confirm");
    await until(() => expect(query("platform-update-problem")).not.toBeNull());
    expect(asked.map(({ path }) => path)).toEqual(["time-zone"]);
  });
});

describe("someone who isn't an owner any more", () => {
  it("keeps nothing of it on the page, nor anything to press", async () => {
    await openDialog();
    expect(query("platform-update-dialog")).not.toBeNull();
    told = "denied";
    await paint(CHURCH, 1);
    await until(() => expect(card()).toBeUndefined());
    for (const gone of [
      "platform-update-dialog",
      "platform-update-looked",
      "platform-update-look-again",
      "platform-update-open-history",
      "system-version",
    ]) {
      expect(query(gone), gone).toBeNull();
    }
    expect(container.textContent).toContain("System isn't available to you");
    // An owner again: what there is, and no window that opens by itself.
    told = READY;
    await paint(CHURCH, 2);
    await until(() => expect(card()).toBe("Version 0.2.16 is readyUpdate"));
    expect(query("platform-update-dialog")).toBeNull();
  });

  it("is told so by the server's refusal, and nothing is asked again", async () => {
    told = planned("2026-12-30T21:02:00Z");
    await open();
    await until(() => expect(query("platform-update-cancel")).not.toBeNull());
    onAsked = () => {
      told = "denied";
      return refused("AUTHORIZATION_DENIED", 403);
    };
    await press("platform-update-cancel");
    await until(() => expect(card()).toBeUndefined());
    await until(() => expect(query("system-version")).toBeNull());
    const before = serve.mock.calls.length;
    await pause(60);
    expect(serve.mock.calls.length).toBe(before);
  });

  it("gets nothing back from an answer that was on its way before", async () => {
    await open();
    await until(() => expect(card()).toBe("Version 0.2.16 is readyUpdate"));
    let arrives = (): void => undefined;
    slow = new Promise((resolve) => {
      arrives = resolve;
    });
    await paint(CHURCH, 1);
    slow = undefined;
    told = "denied";
    await paint(CHURCH, 2);
    await until(() => expect(card()).toBeUndefined());
    await act(async () => arrives());
    await pause(30);
    expect(card()).toBeUndefined();
  });

  it.each([
    ["an answer", () => READY],
    ["a failure", () => "failing" as const],
  ])("gets nothing back from %s to what was asked before the refusal came", async (_, late) => {
    await open();
    await until(() => expect(query("platform-update-ask")).not.toBeNull());
    const gate = () => {
      let end = (): void => undefined;
      slow = new Promise((resolve) => {
        end = resolve;
      });
      return end;
    };
    // Both are asked at once: the one that is refused first, and the other only answered after that.
    const refuse = gate();
    told = "denied";
    await paint(CHURCH, 1);
    const answerLate = gate();
    told = late();
    await paint(CHURCH, 2);
    refuse();
    await until(() => expect(query("platform-update-ask")).toBeNull());
    answerLate();
    await pause(30);
    expect(query("platform-update")).toBeNull();
    expect(query("platform-update-unread")).toBeNull();
    // What is asked anew counts again.
    slow = undefined;
    told = READY;
    await paint(CHURCH, 3);
    await until(() => expect(query("platform-update-ask")).not.toBeNull());
  });

  it("keeps what is shown when it only couldn't be read", async () => {
    await open();
    await until(() => expect(card()).toBe("Version 0.2.16 is readyUpdate"));
    told = "failing";
    await paint(CHURCH, 1);
    await pause(30);
    expect(card()).toBe("Version 0.2.16 is readyUpdate");
  });
});

describe("when it can't be", () => {
  it("says why the server didn't take it", async () => {
    outcome = { reason: "TIME", state: "failed" };
    await openDialog();
    await press("platform-update-confirm");
    await until(() =>
      expect(required("platform-update-problem").textContent).toBe(
        "That moment has passed. Choose again.",
      ),
    );
    expect(required("platform-update-confirm").hasAttribute("disabled")).toBe(false);
    expect(card()).toBe("Version 0.2.16 is readyUpdate");
  });

  it("shows the plan when only the answer to asking was lost", async () => {
    onAsked = () => {
      told = planned(TONIGHT);
      return undefined;
    };
    await openDialog();
    await choose("tonight");
    await press("platform-update-confirm");
    await until(() => expect(card()).toMatch(/Tonight at 3 AM/u));
    expect(query("platform-update-dialog")).toBeNull();
  });

  it("doesn't claim to know when nothing answers", async () => {
    onAsked = () => undefined;
    await openDialog();
    await press("platform-update-confirm");
    await until(() =>
      expect(required("platform-update-problem").textContent).toMatch(/can’t tell/u),
    );
  });

  it("says so when it couldn't be taken back", async () => {
    told = planned(TONIGHT);
    await open();
    await until(() => expect(query("platform-update-cancel")).not.toBeNull());
    onAsked = () => refused("PLATFORM_UPDATE_REQUEST_FAILED", 503);
    await press("platform-update-cancel");
    await until(() =>
      expect(required("platform-update-text").textContent).toBe(
        "Something went wrong. Nothing was changed.",
      ),
    );
  });
});
