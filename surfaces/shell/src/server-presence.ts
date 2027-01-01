import { type EkklesiaHostConfig, PRINCIPAL_PATH, parseHostPrincipal } from "./host-protocol.js";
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
 *
 * **Nothing is changed for someone else.** A page may send a change again by itself once the server is back, and
 * meanwhile another person may have signed in in this browser. So after the server was away the first change
 * waits until it is known who is signed in now, and is never sent when that is somebody else. While the server is
 * away, no change is sent at all.
 */

/** `late`: longer than what keeps it away usually takes. */
export type ServerPresenceState = "here" | "away" | "late";

export interface ServerPresence {
  /** The given config, whose requests are watched. */
  readonly config: EkklesiaHostConfig;
  readonly state: () => ServerPresenceState;
  /** Whether it is away for an update, which takes minutes and not seconds. */
  readonly updating: () => boolean;
  /** How often it has gone away since this page was opened. */
  readonly absences: () => number;
  /** What the server said about going away: in so many seconds, for about so many. `null`: it doesn't. */
  readonly expect: (away: ExpectedAway | null) => void;
  /** Whom this page is open for, or nobody. */
  readonly openFor: (userId: string | undefined) => void;
  /** Asks the server who is signed in now: `null` for nobody, and nothing when it doesn't say. */
  readonly signedIn: () => Promise<string | null | undefined>;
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
  let absences = 0;
  let viewer: string | undefined;
  /** Whether it is still `viewer` who is signed in: not known again since the server went away. */
  let known = true;
  let asking: Promise<string | null | undefined> | undefined;
  const signedIn = (): Promise<string | null | undefined> => {
    asking ??= (async () => {
      try {
        const response = await send(new URL(PRINCIPAL_PATH, config.apiBaseUrl), {
          cache: "no-store",
          credentials: "include",
          headers: { accept: "application/json" },
          redirect: "error",
        });
        const who = response.ok ? parseHostPrincipal(await response.json()) : undefined;
        return who === undefined ? undefined : who.kind === "authenticated" ? who.userId : null;
      } catch {
        return undefined;
      }
    })().finally(() => {
      asking = undefined;
    });
    return asking;
  };
  /** Whether a change may be sent. One that nobody is signed in for is the server's to refuse. */
  const maySend = async (): Promise<boolean> => {
    if (viewer === undefined || known) {
      return true;
    }
    const who = await signedIn();
    known = who === viewer;
    return known || who === null;
  };
  const tell = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };
  const become = (next: ServerPresenceState): void => {
    if (state !== next) {
      state = next;
      tell();
    }
  };
  /** Whoever slept through the notice learns it from what answers in the server's place, which may not be there yet
   * when the first request fails. */
  const lookAt = (response: Response): void => {
    if (!updating && response.headers.has(WAITING_UPDATE_HEADER)) {
      updating = true;
      tell();
    }
  };
  const isBack = async (): Promise<boolean> => {
    try {
      const response = await send(new URL(PROBE_PATH, config.apiBaseUrl), {
        cache: "no-store",
        redirect: "error",
      });
      lookAt(response);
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
    known = false;
    if (change !== undefined) {
      changes.unanswered(change);
    }
    if (state === "here") {
      updating ||= isDue();
      absences += 1;
      become("away");
      void waitUntilBack();
    }
  };
  const isDue = (): boolean => expected !== undefined && Date.now() >= expected.at - DUE_EARLY_MS;
  return {
    absences: () => absences,
    config: {
      ...config,
      fetch: async (input, init) => {
        // What `fetch` itself goes by: a `Request` has its own method and signal, and `init` comes before them.
        const request = input instanceof Request ? input : undefined;
        const signal = init?.signal === undefined ? request?.signal : init.signal;
        const change = changeRequest(
          init?.method ?? request?.method,
          new URL(input instanceof Request ? input.url : input, config.apiBaseUrl).href,
        );
        if (change !== undefined && !(await maySend())) {
          changes.unanswered(change);
          // What it would have been answered by whatever stands in the server's place.
          return new Response("", { status: 503 });
        }
        let response: Response;
        try {
          response = await send(input, init);
        } catch (error) {
          // A page that is left gives up its own requests: that says nothing about the server.
          if (signal?.aborted !== true && (state !== "here" || isDue())) {
            wentAway(change);
          }
          throw error;
        }
        if (answeredForTheServer(response)) {
          wentAway(change);
          lookAt(response);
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
    openFor: (userId) => {
      if (viewer !== userId) {
        viewer = userId;
        // Whoever just signed in is who is signed in.
        known = true;
      }
    },
    signedIn,
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    updating: () => updating,
  };
}
