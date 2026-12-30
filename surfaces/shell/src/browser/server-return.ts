import { createContext } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { loadHostPrincipal } from "../host-protocol.js";
import type { ServerPresence } from "../server-presence.js";

/**
 * How a page of the shell finds out what became of a change that got no answer because the server went away
 * (ADR 0152 §10). The page compares what is there with what it sent, and may send it again only when that is the same as
 * sending it once; and only for the same person, in a session that is still good. A module's requests are never
 * repeated: that is the module's to do, or the person's.
 */
export interface MissedChange {
  /** Once the server answers again: whether whoever made the change is still the one who is signed in. */
  readonly back: () => Promise<boolean>;
  /** The page knows what became of it, and says so itself when it isn't saved. */
  readonly settled: (saved: boolean) => void;
}

export interface ServerReturn {
  /** Nothing, unless `request` (`PUT /api/v1/…`) was among what the server didn't answer when it went away. */
  readonly missed: (request: string) => MissedChange | undefined;
}

export const ServerReturnContext = createContext<ServerReturn | undefined>(undefined);

export function createServerReturn(
  config: EkklesiaHostConfig,
  presence: ServerPresence,
  viewerId: string,
): ServerReturn {
  const untilHere = (): Promise<void> =>
    new Promise((resolve) => {
      if (presence.state() === "here") {
        resolve();
        return;
      }
      const stop = presence.subscribe(() => {
        if (presence.state() === "here") {
          stop();
          resolve();
        }
      });
    });
  return {
    missed: (request) =>
      presence.state() !== "here" && presence.changes.claim(request)
        ? {
            back: async () => {
              await untilHere();
              try {
                const principal = await loadHostPrincipal(config);
                return principal.kind === "authenticated" && principal.userId === viewerId;
              } catch {
                return false;
              }
            },
            settled: (saved) => presence.changes.answered(request, saved),
          }
        : undefined,
  };
}
