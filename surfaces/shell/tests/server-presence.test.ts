import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createServerPresence,
  retryDelayMs,
  type ServerPresenceState,
} from "../src/server-presence.js";

/**
 * Whether the server answers, seen from the Dashboard's own requests (ADR 0143 §5): away once the web
 * server answers in its place, back once it answers itself, and never away for anything else.
 */

const apiBaseUrl = "https://dashboard.example.test";
const TIMING = { lateMs: 60, lateUpdateMs: 200, retryMs: 5 };
/** Lets that many more tries pass, on a clock that nothing else moves. */
const tries = (count: number) => vi.advanceTimersByTimeAsync(count * TIMING.retryMs);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const PROXY = () => new Response("Bad gateway", { status: 502 });
const PRESENTATION = "/api/v1/installation/presentation";

function watched(answer: (path: string) => Response) {
  const send = vi.fn(async (input: RequestInfo | URL) => answer(new URL(String(input)).pathname));
  const presence = createServerPresence(
    { apiBaseUrl, fetch: send as unknown as typeof fetch },
    TIMING,
  );
  const seen: ServerPresenceState[] = [];
  const stop = presence.subscribe(() => seen.push(presence.state()));
  const ask = (path = "/api/v1/devices", init?: RequestInit) =>
    presence.config.fetch?.(`${apiBaseUrl}${path}`, init);
  return { ask, presence, seen, send, stop };
}

describe("the server's presence", () => {
  it("is away while the web server answers for it, and here once it answers itself", async () => {
    let away = true;
    const { ask, presence, seen, send } = watched(() => (away ? PROXY() : Response.json({})));
    expect(presence.state()).toBe("here");

    // The page still gets the answer there was.
    expect((await ask())?.status).toBe(502);
    expect(presence.state()).toBe("away");
    await ask();
    await tries(2);
    expect(send.mock.calls.filter(([input]) => String(input).endsWith(PRESENTATION))).toHaveLength(
      2,
    );
    expect(presence.state()).toBe("away");
    away = false;
    await tries(1);
    expect(seen).toEqual(["away", "here"]);

    // Nothing is asked while it answers.
    const calls = send.mock.calls.length;
    await tries(4);
    expect(send.mock.calls.length).toBe(calls);

    away = true;
    await ask();
    expect(presence.state()).toBe("away");
    away = false;
    await tries(1);
    expect(presence.state()).toBe("here");
  });

  it("is late once it is away for longer than a change takes", async () => {
    let away = true;
    const { ask, presence, seen } = watched(() => (away ? PROXY() : Response.json({})));
    await ask();
    await tries(TIMING.lateMs / TIMING.retryMs - 1);
    expect(presence.state()).toBe("away");
    await tries(1);
    expect(presence.state()).toBe("late");
    away = false;
    await tries(1);
    expect(seen).toEqual(["away", "late", "here"]);
  });

  it("takes the API's own failures, and a request that got no answer, for neither", async () => {
    const answers = [
      () => Response.json({ code: "MODULE_REQUEST_FAILED" }, { status: 503 }),
      () => Response.json({ code: "SOMETHING" }, { status: 502 }),
      () => new Response(null, { status: 500 }),
      () => new Response("Not found", { status: 404 }),
      () => {
        throw new TypeError("Failed to fetch");
      },
    ];
    for (const answer of answers) {
      const { ask, presence } = watched(answer);
      await ask()?.catch(() => undefined);
      expect(presence.state()).toBe("here");
    }
  });
});

describe("an update of the platform", () => {
  const lost = () => {
    throw new TypeError("Failed to fetch");
  };

  it("takes minutes, once everyone was told that the server goes away now", async () => {
    let answer: () => Response = () => Response.json({});
    const { ask, presence, seen } = watched(() => answer());
    presence.expect({ inSeconds: 10, seconds: null });
    // Not yet: a server that starts again before is away for something else.
    answer = PROXY;
    await ask();
    expect([presence.state(), presence.updating()]).toEqual(["away", false]);
    answer = () => Response.json({});
    await tries(1);
    expect(presence.state()).toBe("here");

    presence.expect({ inSeconds: 10, seconds: null });
    await vi.advanceTimersByTimeAsync(5_000);
    answer = PROXY;
    await ask();
    expect([presence.state(), presence.updating()]).toEqual(["away", true]);
    await tries(TIMING.lateMs / TIMING.retryMs);
    expect(presence.state()).toBe("away");
    await tries((TIMING.lateUpdateMs - TIMING.lateMs) / TIMING.retryMs);
    expect(presence.state()).toBe("late");
    answer = () => Response.json({});
    await tries(1);
    expect(presence.updating()).toBe(false);
    expect(seen).toEqual(["away", "here", "away", "late", "here"]);
  });

  it("is waited for three times as long as it was said to take", async () => {
    const { ask, presence } = watched(PROXY);
    presence.expect({ inSeconds: 0, seconds: 1 });
    await ask();
    await vi.advanceTimersByTimeAsync(2_990);
    expect(presence.state()).toBe("away");
    await vi.advanceTimersByTimeAsync(15);
    expect(presence.state()).toBe("late");
  });

  it("is known from what answers in the server's place, too", async () => {
    let headers: Record<string, string> = {};
    const { ask, presence, seen } = watched(() => new Response("", { headers, status: 503 }));
    await ask();
    expect(presence.updating()).toBe(false);
    headers = { "ekklesia-updating": "1" };
    await tries(1);
    expect(presence.updating()).toBe(true);
    // Whoever watches was told, though it was away before.
    expect(seen).toEqual(["away", "away"]);
  });

  it("is told at once when a page's own request is the first to show it", async () => {
    let headers: Record<string, string> = {};
    const { ask, presence } = watched(() => new Response("", { headers, status: 503 }));
    const told: boolean[] = [];
    presence.subscribe(() => told.push(presence.updating()));
    // The web server itself, before anything stands in the server's place.
    await ask();
    headers = { "ekklesia-updating": "1" };
    await ask();
    expect(told).toEqual([false, true]);
    await ask();
    await tries(2);
    expect(told).toEqual([false, true]);
  });

  it("makes a request that got no answer one that the server didn't answer, only once it is due", async () => {
    const { ask, presence } = watched(lost);
    await ask()?.catch(() => undefined);
    presence.expect({ inSeconds: 10, seconds: 90 });
    await ask()?.catch(() => undefined);
    presence.expect({ inSeconds: 0, seconds: 90 });
    presence.expect(null);
    await ask()?.catch(() => undefined);
    expect(presence.state()).toBe("here");
    // A page that was left gives up what it asked for.
    presence.expect({ inSeconds: 0, seconds: 90 });
    await ask("/api/v1/devices", { signal: AbortSignal.abort() })?.catch(() => undefined);
    expect(presence.state()).toBe("here");
    await expect(ask()).rejects.toThrow("Failed to fetch");
    expect(presence.state()).toBe("away");
  });
});

describe("what the page sent meanwhile", () => {
  const EVENTS = "/api/v1/modules/calendar/events";
  const POST = { body: "{}", method: "POST" };

  it("isn't known to be saved, whatever is answered at the same address later", async () => {
    let answer: () => Response = PROXY;
    const { ask, presence } = watched((path) =>
      path === PRESENTATION ? Response.json({}) : answer(),
    );
    await ask();
    expect(presence.changes.state()).toBe("none");
    await ask(EVENTS, POST);
    expect(presence.changes.state()).toBe("unsaved");
    await tries(1);
    expect([presence.state(), presence.changes.state()]).toEqual(["here", "unsaved"]);
    answer = () => Response.json({}, { status: 201 });
    await ask(EVENTS);
    expect(presence.changes.state()).toBe("unsaved");
    // With the same in it or something else: this may be another one, and the first one may not be there.
    await ask(EVENTS, POST);
    await ask(EVENTS, { body: '{"title":"Another"}', method: "POST" });
    expect(presence.changes.state()).toBe("unsaved");
    presence.changes.forget();
    expect(presence.changes.state()).toBe("none");
  });

  it("is one when a page asks with a Request of its own, too", async () => {
    const send = vi.fn(async () => PROXY());
    const presence = createServerPresence(
      { apiBaseUrl, fetch: send as unknown as typeof fetch },
      TIMING,
    );
    const { fetch: ask } = presence.config;
    await ask?.(new Request(`${apiBaseUrl}${EVENTS}`));
    expect([presence.state(), presence.changes.state()]).toEqual(["away", "none"]);
    // What `fetch` is given beside it comes before what the request says of itself.
    await ask?.(new Request(`${apiBaseUrl}${EVENTS}`, POST), { body: null, method: "GET" });
    expect(presence.changes.state()).toBe("none");
    await ask?.(new Request(`${apiBaseUrl}${EVENTS}`, POST));
    expect(presence.changes.state()).toBe("unsaved");
  });

  it("isn't sent for someone else, however the page asks", async () => {
    let who = "u_one";
    let away = false;
    const { presence, send } = watched((path) =>
      away
        ? PROXY()
        : Response.json(path === "/api/v1/principal" ? { kind: "authenticated", userId: who } : {}),
    );
    presence.openFor("u_one");
    away = true;
    await presence.config.fetch?.(`${apiBaseUrl}${EVENTS}`);
    away = false;
    who = "u_other";
    await tries(1);
    expect(presence.state()).toBe("here");
    send.mockClear();
    const answer = await presence.config.fetch?.(new Request(`${apiBaseUrl}${EVENTS}`, POST));
    expect(answer?.status).toBe(503);
    expect(send.mock.calls.map(([input]) => String(input))).toEqual([
      `${apiBaseUrl}/api/v1/principal`,
    ]);
    expect(presence.changes.state()).toBe("unsaved");
  });

  it("says nothing of the server when a page gives its own Request up", async () => {
    const { presence } = watched(() => {
      throw new TypeError("Failed to fetch");
    });
    presence.expect({ inSeconds: 0, seconds: 90 });
    const given = new Request(`${apiBaseUrl}${EVENTS}`, { ...POST, signal: AbortSignal.abort() });
    await presence.config.fetch?.(given)?.catch(() => undefined);
    expect([presence.state(), presence.changes.state()]).toEqual(["here", "none"]);
    // `null` beside it: this one isn't given up with that signal.
    await presence.config.fetch?.(given, { signal: null })?.catch(() => undefined);
    expect([presence.state(), presence.changes.state()]).toEqual(["away", "unsaved"]);
  });

  it("is its page's own business when the server is there", async () => {
    for (const answer of [
      () => Response.json({ code: "EVENT_INVALID" }, { status: 400 }),
      () => Response.json({ code: "MODULE_REQUEST_FAILED" }, { status: 503 }),
      () => {
        throw new TypeError("Failed to fetch");
      },
    ]) {
      const { ask, presence } = watched(answer);
      await ask(EVENTS, POST)?.catch(() => undefined);
      expect(presence.changes.state()).toBe("none");
    }
  });
});

describe("the wait before the server is tried once more", () => {
  it("grows up to half a minute, and is never the same for every page", () => {
    const waits = (random: number) =>
      [0, 1, 2, 3, 4, 5, 50].map((n) => retryDelayMs(n, () => random));
    expect(waits(0)).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000]);
    expect(waits(1)).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  });
});
