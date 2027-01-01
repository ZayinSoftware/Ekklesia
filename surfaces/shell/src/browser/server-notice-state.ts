import { useEffect, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { readServerNotice } from "../platform-update-protocol.js";
import type { ServerPresence } from "../server-presence.js";
import { failureOf } from "./identity-settings.js";

export interface ServerNoticeTiming {
  readonly everyMs: number;
  /** Once it is about to go away, until it has. */
  readonly nearMs: number;
}

const TIMING: ServerNoticeTiming = { everyMs: 30_000, nearMs: 3_000 };

export interface ServerNoticeState {
  /** When it goes away, by this browser's clock, and for about how many seconds. */
  readonly away: { readonly at: number; readonly seconds: number | null } | null;
  /** The server has a newer Dashboard than this page. */
  readonly newer: boolean;
}

const NOTHING: ServerNoticeState = { away: null, newer: false };

/**
 * What the server tells everyone who has the Dashboard open (ADR 0152 §10), asked for twice a minute, which also
 * tells it that this one is open. While the server is away nothing is asked but whether it is back, by
 * `presence`. Someone who isn't signed in any more isn't told anything, and asks no more.
 */
export function useServerNotice(
  config: EkklesiaHostConfig,
  presence: ServerPresence | undefined,
  /** Who is signed in, or nothing. */
  viewerId: string | undefined,
  timing: ServerNoticeTiming = TIMING,
): ServerNoticeState {
  const [notice, setNotice] = useState<ServerNoticeState>(NOTHING);
  /** Which Dashboard this page is: the one the server had when it first said. */
  const mine = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (presence === undefined || viewerId === undefined) {
      setNotice(NOTHING);
      return;
    }
    const left = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (): Promise<void> => {
      clearTimeout(timer);
      if (presence.state() !== "here") {
        return;
      }
      let next = timing.everyMs;
      try {
        const { away, dashboard } = await readServerNotice(config, left.signal);
        if (left.signal.aborted) {
          return;
        }
        mine.current ??= dashboard;
        presence.expect(away);
        setNotice({
          away:
            away === null
              ? null
              : { at: Date.now() + away.inSeconds * 1_000, seconds: away.seconds },
          newer: dashboard !== mine.current,
        });
        if (away !== null) {
          next = Math.min(next, away.inSeconds * 1_000 + timing.nearMs);
        }
      } catch (error) {
        const { status } = failureOf(error);
        if (left.signal.aborted || status === 401 || status === 403) {
          return;
        }
      }
      // Two answers at once, as when the server comes back: one goes on asking.
      clearTimeout(timer);
      timer = setTimeout(() => void ask(), next);
    };
    void ask();
    const stop = presence.subscribe(() => {
      if (presence.state() === "here") {
        void ask();
      } else {
        // It is away now, so nothing it said about going away is true any more.
        setNotice((current) => (current.away === null ? current : { ...current, away: null }));
      }
    });
    return () => {
      left.abort();
      clearTimeout(timer);
      stop();
    };
  }, [config, presence, timing, viewerId]);
  return notice;
}
