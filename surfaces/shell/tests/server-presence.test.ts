import { describe, expect, it, vi } from "vitest";
import { createServerPresence, type ServerPresenceState } from "../src/server-presence.js";

/**
 * Whether the server answers, seen from the Dashboard's own requests (ADR 0143 §5): away once the web
 * server answers in its place, back once it answers itself, and never away for anything else.
 */

const apiBaseUrl = "https://dashboard.example.test";
const TIMING = { lateMs: 60, retryMs: 5 };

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
    await vi.waitFor(() =>
      expect(
        send.mock.calls.filter(([input]) => String(input).endsWith(PRESENTATION)).length,
      ).toBeGreaterThan(1),
    );
    away = false;
    await vi.waitFor(() => expect(presence.state()).toBe("here"));
    expect(seen).toEqual(["away", "here"]);

    // Nothing is asked while it answers.
    const calls = send.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 4 * TIMING.retryMs));
    expect(send.mock.calls.length).toBe(calls);

    away = true;
    await ask();
    expect(presence.state()).toBe("away");
    away = false;
    await vi.waitFor(() => expect(presence.state()).toBe("here"));
  });

  it("is late once it is away for longer than a change takes", async () => {
    let away = true;
    const { ask, presence, seen } = watched(() => (away ? PROXY() : Response.json({})));
    await ask();
    await vi.waitFor(() => expect(presence.state()).toBe("late"));
    away = false;
    await vi.waitFor(() => expect(presence.state()).toBe("here"));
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
