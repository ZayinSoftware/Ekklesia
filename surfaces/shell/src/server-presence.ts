import type { EkklesiaHostConfig } from "./host-protocol.js";

/**
 * Whether the server is answering, seen from the Dashboard's own requests.
 *
 * Installing, removing, or turning a module on or off starts the server again, and for those few
 * seconds the web server in front of it answers in its place. Anyone who has the Dashboard open then
 * sees that it is coming back, instead of a page that fails, and the Dashboard goes on by itself.
 *
 * Only an answer the web server gives instead of the API counts: 502 or above, without the JSON every
 * failure of the API's own has. A request that gets no answer at all says as much about this browser's
 * network as about the server, so it is left to the page that made it.
 */

/** `late`: longer than any module change takes. */
export type ServerPresenceState = "here" | "away" | "late";

export interface ServerPresence {
  /** The given config, whose requests are watched. */
  readonly config: EkklesiaHostConfig;
  readonly state: () => ServerPresenceState;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface ServerPresenceTiming {
  readonly retryMs: number;
  readonly lateMs: number;
}

const TIMING: ServerPresenceTiming = { lateMs: 120_000, retryMs: 1_500 };

/** How long to wait before the server is tried once more: longer each time, up to half a minute, and not
 * the same for every page, so that many of them don't all come at once. */
export function retryDelayMs(tries: number, random: () => number = Math.random): number {
  return Math.min(2_000 * 2 ** tries, 30_000) * (0.5 + random() / 2);
}

/** Public, and cheap: what the sign-in page reads too. */
const PROBE_PATH = "/api/v1/installation/presentation";

function answeredForTheServer(response: Response): boolean {
  return (
    response.status >= 502 &&
    !(response.headers.get("content-type") ?? "").includes("application/json")
  );
}

export function createServerPresence(
  config: EkklesiaHostConfig,
  timing: ServerPresenceTiming = TIMING,
): ServerPresence {
  const send: typeof fetch = config.fetch ?? ((input, init) => fetch(input, init));
  const listeners = new Set<() => void>();
  let state: ServerPresenceState = "here";
  const become = (next: ServerPresenceState): void => {
    if (state !== next) {
      state = next;
      for (const listener of listeners) {
        listener();
      }
    }
  };
  const isBack = async (): Promise<boolean> => {
    try {
      const response = await send(new URL(PROBE_PATH, config.apiBaseUrl), {
        cache: "no-store",
        redirect: "error",
      });
      return response.ok;
    } catch {
      return false;
    }
  };
  const waitUntilBack = async (): Promise<void> => {
    let waited = 0;
    do {
      await new Promise((resolve) => setTimeout(resolve, timing.retryMs));
      waited += timing.retryMs;
      if (waited >= timing.lateMs) {
        become("late");
      }
    } while (!(await isBack()));
    become("here");
  };
  return {
    config: {
      ...config,
      fetch: async (input, init) => {
        const response = await send(input, init);
        if (state === "here" && answeredForTheServer(response)) {
          become("away");
          void waitUntilBack();
        }
        return response;
      },
    },
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
