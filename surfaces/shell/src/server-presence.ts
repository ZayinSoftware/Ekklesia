import type { EkklesiaHostConfig } from "./host-protocol.js";
import {
  changeRequest,
  createUnansweredChanges,
  type UnansweredChanges,
} from "./unanswered-changes.js";
import { WAITING_UPDATE_HEADER } from "./waiting/state.js";

/**
 * Whether the server is answering, seen from the Dashboard's own requests.
 *
 * Installing, removing, or turning a module on or off starts the server again, and for those few
 * seconds something else answers in its place. An update of the platform takes minutes (ADR 0152 §10).
 * Anyone who has the Dashboard open then sees that it is coming back, instead of a page that fails, and the
 * Dashboard goes on by itself.
 *
 * Only an answer that is given instead of the API's counts: 502 or above, without the JSON every
 * failure of the API's own has. A request that gets no answer at all says as much about this browser's
 * network as about the server, so it is left to the page that made it, unless everyone was told that the
 * server goes away now.
 */

/** `late`: longer than what keeps it away usually takes. */
export type ServerPresenceState = "here" | "away" | "late";

export interface ServerPresence {
  /** The given config, whose requests are watched. */
  readonly config: EkklesiaHostConfig;
  readonly state: () => ServerPresenceState;
  /** Whether it is away for an update, which takes minutes and not seconds. */
  readonly updating: () => boolean;
  /** What the server said about going away: in so many seconds, for about so many. `null`: it doesn't. */
  readonly expect: (away: ExpectedAway | null) => void;
  /** What this page sent meanwhile and got no answer to. */
  readonly changes: UnansweredChanges;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface ExpectedAway {
  readonly inSeconds: number;
  readonly seconds: number | null;
}

export interface ServerPresenceTiming {
  readonly retryMs: number;
  /** After a change of the modules, and at least after an update. */
  readonly lateMs: number;
  readonly lateUpdateMs: number;
}

/** The server counts whole seconds, and its answer took a moment to get here. */
const DUE_EARLY_MS = 5_000;

const TIMING: ServerPresenceTiming = { lateMs: 120_000, lateUpdateMs: 600_000, retryMs: 1_500 };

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
  const changes = createUnansweredChanges();
  let state: ServerPresenceState = "here";
  /** The update everyone was told of: when it begins, by this browser's clock, and how long it takes. */
  let expected: { readonly at: number; readonly seconds: number | null } | undefined;
  let updating = false;
  const become = (next: ServerPresenceState): void => {
    if (state !== next) {
      state = next;
      for (const listener of listeners) {
        listener();
      }
    }
  };
  /** Whoever slept through the notice learns it from what answers in the server's place. */
  const lookAt = (response: Response): void => {
    updating ||= response.headers.has(WAITING_UPDATE_HEADER);
  };
  const isBack = async (): Promise<boolean> => {
    try {
      const response = await send(new URL(PROBE_PATH, config.apiBaseUrl), {
        cache: "no-store",
        redirect: "error",
      });
      const was = updating;
      lookAt(response);
      if (updating && !was) {
        for (const listener of listeners) {
          listener();
        }
      }
      return response.ok;
    } catch {
      return false;
    }
  };
  const lateAfterMs = (): number =>
    updating ? Math.max(timing.lateUpdateMs, 3_000 * (expected?.seconds ?? 0)) : timing.lateMs;
  const waitUntilBack = async (): Promise<void> => {
    let waited = 0;
    do {
      await new Promise((resolve) => setTimeout(resolve, timing.retryMs));
      waited += timing.retryMs;
      if (waited >= lateAfterMs()) {
        become("late");
      }
    } while (!(await isBack()));
    expected = undefined;
    updating = false;
    become("here");
  };
  const wentAway = (change: string | undefined): void => {
    if (change !== undefined) {
      changes.unanswered(change);
    }
    if (state === "here") {
      updating ||= isDue();
      become("away");
      void waitUntilBack();
    }
  };
  const isDue = (): boolean => expected !== undefined && Date.now() >= expected.at - DUE_EARLY_MS;
  return {
    config: {
      ...config,
      fetch: async (input, init) => {
        const change = changeRequest(
          init?.method,
          new URL(input instanceof Request ? input.url : input, config.apiBaseUrl).href,
        );
        let response: Response;
        try {
          response = await send(input, init);
        } catch (error) {
          // A page that is left gives up its own requests: that says nothing about the server.
          if (init?.signal?.aborted !== true && (state !== "here" || isDue())) {
            wentAway(change);
          }
          throw error;
        }
        if (answeredForTheServer(response)) {
          lookAt(response);
          wentAway(change);
        } else if (change !== undefined) {
          changes.answered(change, response.ok);
        }
        return response;
      },
    },
    changes,
    expect: (away) => {
      expected =
        away === null
          ? undefined
          : { at: Date.now() + away.inSeconds * 1_000, seconds: away.seconds };
    },
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    updating: () => updating,
  };
}
