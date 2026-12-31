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
const TIMING = { lateMs: 60, retryMs: 5 };
/** Lets that many more tries pass, on a clock that nothing else moves. */
const tries = (count: number) => vi.advanceTimersByTimeAsync(count * TIMING.retryMs);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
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
  const ask = (path = "/api/v1/devices") => presence.config.fetch?.(`${apiBaseUrl}${path}`);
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

describe("the wait before the server is tried once more", () => {
  it("grows up to half a minute, and is never the same for every page", () => {
    const waits = (random: number) =>
      [0, 1, 2, 3, 4, 5, 50].map((n) => retryDelayMs(n, () => random));
    expect(waits(0)).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000]);
    expect(waits(1)).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  });
});
