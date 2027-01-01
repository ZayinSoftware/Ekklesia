import { Button } from "@ekklesia/ui";
import { type ReactElement, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ServerPresence } from "../server-presence.js";
import { readingOf, serverLine } from "./server-line.js";
import type { ServerNoticeState } from "./server-notice-state.js";
import { ShellIcon } from "./shell-icons.js";

/** How long "saved" stands there. */
const SAVED_MS = 6_000;
/** How often the minutes are counted again. */
const TICK_MS = 5_000;

/**
 * At the foot of the Dashboard, for everyone who has it open: that the server goes away soon, is coming back, or has
 * a newer Dashboard, and what became of a change that got no answer (ADR 0143 §5, ADR 0152 §10). The page above it
 * stays as it is, with everything typed: only the person reloads it.
 */
export function ServerAwayStrip(props: {
  readonly notice: ServerNoticeState;
  readonly onReload?: (() => void) | undefined;
  /** The page says itself when the update is. */
  readonly plannedHere: boolean;
  readonly presence: ServerPresence;
}): ReactElement {
  const { notice, onReload, presence } = props;
  const { changes } = presence;
  const state = useSyncExternalStore(presence.subscribe, presence.state, presence.state);
  const updating = useSyncExternalStore(presence.subscribe, presence.updating, presence.updating);
  const unanswered = useSyncExternalStore(changes.subscribe, changes.state, changes.state);
  const [now, setNow] = useState(Date.now);
  const { at, seconds } = notice.away ?? {};
  useEffect(() => {
    if (at === undefined) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [at]);

  const away =
    at === undefined
      ? null
      : { inSeconds: Math.max(0, (at - now) / 1_000), seconds: seconds ?? null };
  const line = serverLine({
    away,
    changes: unanswered,
    newer: notice.newer && onReload !== undefined,
    plannedHere: props.plannedHere,
    state,
    updating,
  });
  const saved = line?.kind === "saved";
  useEffect(() => {
    if (!saved) {
      return;
    }
    const timer = setTimeout(changes.seen, SAVED_MS);
    return () => clearTimeout(timer);
  }, [changes, saved]);

  const reading = readingOf(line, away);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read aloud anew only when it is another reading.
  const aloud = useMemo(
    () => (line === undefined ? "" : [line.title, line.detail].filter(Boolean).join(". ")),
    [reading],
  );
  return (
    <div className="ek-shell-away">
      {/* Always there, so that what appears in it is announced. */}
      <span aria-live="polite" className="ek-shell-visually-hidden">
        {aloud}
      </span>
      {line === undefined ? undefined : (
        <div className="ek-shell-away__line" data-kind={line.kind} data-testid="server-away">
          <ShellIcon name={line.icon} />
          <p>
            {line.title}
            {line.detail === undefined ? undefined : <small>{line.detail}</small>}
          </p>
          {line.kind === "newer" ? (
            <Button data-testid="server-away-reload" onClick={onReload} size="sm">
              Reload
            </Button>
          ) : line.kind === "check" ? (
            <Button data-testid="server-away-checked" onClick={changes.forget} size="sm">
              OK
            </Button>
          ) : undefined}
        </div>
      )}
    </div>
  );
}
