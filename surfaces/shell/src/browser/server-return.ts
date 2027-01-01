import { createContext } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { changesFrom } from "../installation-protocol.js";
import type { ServerPresence } from "../server-presence.js";

/**
 * How a page of the shell finds out what became of a change that got no answer because the server went away
 * (ADR 0152 §10): it reads what is there now and compares it with what it sent. **Nothing is sent again by itself.**
 * Who is signed in can change between any look and any request, so only the person can say that it is still theirs
 * to send, by pressing the button. A module's requests are the module's.
 */
export type ReadBack<View> =
  | { readonly kind: "read"; readonly view: View }
  /** Someone else is signed in by now, or nobody, and nothing here is theirs to see. */
  | { readonly kind: "other" }
  /** The page was left meanwhile. */
  | { readonly kind: "left" }
  /** It couldn't be read, or not who is signed in. */
  | { readonly kind: "unknown" };

export interface MissedChange {
  /** Reads what is there once the server answers again, for as long as the page is there, and only for whoever made
   * the change: they are still the one who is signed in before it is read, and after. */
  readonly read: <View>(read: () => Promise<View>, left: AbortSignal) => Promise<ReadBack<View>>;
  /** The page knows what became of it, and says so itself when it isn't saved. */
  readonly settled: (saved: boolean) => void;
}

/**
 * What becomes of a pick that had to wait for the one before it, when nobody presses anything:
 * - `goes-on`: whoever picked it is still signed in, and the server hasn't been away since.
 * - `other`: someone else is signed in by now, or nobody. It goes with whoever picked it.
 * - `waits`: the server has been away since, so only the person sends it.
 * - `unknown`: it can't be told who is signed in. Only the person sends it, and nothing that was answered is shown.
 */
export type Standing = "goes-on" | "other" | "unknown" | "waits";

export interface ServerReturn {
  /** Taken when something is picked. Asked again right before it would be sent by itself. */
  readonly picked: () => () => Promise<Standing>;
  /** For changes that go out some time after the person's hand: the server takes them only from whoever this page is
   * open for, even when someone else signs in right before they arrive. */
  readonly mine: (config: EkklesiaHostConfig) => EkklesiaHostConfig;
  /** `request` was never sent, and the page that would say so is gone. */
  readonly unsent: (request: string) => void;
  /** Nothing, unless `request` (`PUT /api/v1/…`) was among what the server didn't answer when it went away. */
  readonly missed: (request: string) => MissedChange | undefined;
}

export const ServerReturnContext = createContext<ServerReturn | undefined>(undefined);

export function createServerReturn(presence: ServerPresence, viewerId: string): ServerReturn {
  const isHere = (): boolean => presence.state() === "here";
  const untilHere = (left: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (isHere() || left.aborted) {
        resolve();
        return;
      }
      const done = (): void => {
        stop();
        left.removeEventListener("abort", done);
        resolve();
      };
      const stop = presence.subscribe(() => {
        if (isHere()) {
          done();
        }
      });
      left.addEventListener("abort", done);
    });
  const someoneElse = async (): Promise<"other" | "unknown" | undefined> => {
    const who = await presence.signedIn();
    return who === viewerId ? undefined : who === undefined ? "unknown" : "other";
  };
  const readOnce = async <View>(read: () => Promise<View>): Promise<ReadBack<View>> => {
    const before = await someoneElse();
    if (before !== undefined) {
      return { kind: before };
    }
    try {
      const view = await read();
      const after = await someoneElse();
      return after === undefined ? { kind: "read", view } : { kind: after };
    } catch {
      return { kind: "unknown" };
    }
  };
  return {
    picked: () => {
      const absences = presence.absences();
      return async () => {
        const who = await someoneElse();
        return who ?? (presence.absences() === absences ? "goes-on" : "waits");
      };
    },
    mine: (config) => changesFrom(config, viewerId),
    unsent: presence.changes.unanswered,
    missed: (request) => {
      const change = isHere() ? undefined : presence.changes.claim(request);
      return change === undefined
        ? undefined
        : {
            read: async (read, left) => {
              for (;;) {
                await untilHere(left);
                const found = left.aborted ? undefined : await readOnce(read);
                if (found === undefined || left.aborted) {
                  return { kind: "left" };
                }
                // It went away again meanwhile.
                if (found.kind !== "unknown" || isHere()) {
                  return found;
                }
              }
            },
            settled: change.settle,
          };
    },
  };
}
