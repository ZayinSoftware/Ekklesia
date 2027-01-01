import { Button } from "@ekklesia/ui";
import {
  type ReactElement,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import { type InstallationSystem, requestBackup } from "../installation-protocol.js";
import { ShellIcon } from "./shell-icons.js";
import { backupNowWords } from "./system-copy.js";

type Backups = Pick<InstallationSystem, "backupNow" | "backups">;

/** How soon a page looks again while a backup that was asked for waits, and while one is under way. */
const LOOK_AGAIN_MS = Object.freeze({ running: 10_000, waiting: 2_500 });

/** How soon a page that shows this has to look again, or nothing while no backup waits or runs. */
export function backupLookAgainMs(system: Backups, now: Date): number | undefined {
  const { moving } = backupNowWords(system, now);
  return moving === undefined ? undefined : LOOK_AGAIN_MS[moving];
}

/**
 * "Back up now" (ADR 0167 §13), and in its place what became of it. The page reads `system`, and reads it
 * again when it is told that a backup was asked for, and for as long as {@link backupLookAgainMs} says.
 */
export function BackupNow(props: {
  readonly config: EkklesiaHostConfig;
  readonly system: Backups;
  readonly now: Date;
  readonly onAsked: () => void;
  /** Where it goes with whoever pressed it, once the backup is done: they need a place to go on from. */
  readonly onGone?: (() => void) | undefined;
}): ReactElement | null {
  const { config, onAsked, system } = props;
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  /** What the page showed when the server took the request: nothing it says of it is newer than that. */
  const [takenBefore, setTakenBefore] = useState<Backups>();
  const shown = useRef(system);
  const words = useRef<HTMLParagraphElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    shown.current = system;
  }, [system]);

  const said = backupNowWords(system, props.now);
  if (failed && said.moving !== undefined) {
    setFailed(false);
  }
  const wait = asking || (takenBefore === system && said.moving === undefined);
  const moving = wait ? "waiting" : said.moving;
  const press = wait ? undefined : said.press;
  const line = wait
    ? "Waiting to start"
    : failed && press !== undefined
      ? "The server couldn't be asked."
      : said.words;

  // The button goes while a backup waits or runs, and whoever pressed it keeps their place.
  useLayoutEffect(() => {
    if (press === undefined && pressed.current) {
      pressed.current = false;
      words.current?.focus();
    }
  }, [press]);
  const gone = useRef(props.onGone);
  useLayoutEffect(() => {
    gone.current = props.onGone;
  }, [props.onGone]);
  useLayoutEffect(
    () => () => {
      if (words.current !== null && words.current === document.activeElement) {
        gone.current?.();
      }
    },
    [],
  );

  const ask = async (): Promise<void> => {
    pressed.current = true;
    setAsking(true);
    setFailed(false);
    try {
      await requestBackup(config);
      setTakenBefore(shown.current);
    } catch {
      setFailed(true);
    }
    setAsking(false);
    onAsked();
  };

  if (press === undefined && line === undefined && moving === undefined) {
    return null;
  }
  return (
    <div className="ek-shell-backup-now">
      {press === undefined ? undefined : (
        <Button data-testid="backup-now" onClick={() => void ask()} variant="secondary">
          {failed ? "Try again" : press}
        </Button>
      )}
      <p
        aria-live="polite"
        className="ek-shell-backup-now__words"
        data-testid="backup-now-words"
        ref={words}
        tabIndex={-1}
      >
        {line === undefined ? undefined : (
          <>
            {moving === undefined ? undefined : <ShellIcon name="busy" size={18} />}
            {line}
          </>
        )}
      </p>
    </div>
  );
}

/** Says that a backup is done which the page saw waiting or running. On the page itself that is plain to see. */
export function BackupDone(props: {
  readonly place?: RefObject<HTMLParagraphElement | null>;
  readonly system: Backups | undefined;
}): ReactElement {
  const { system } = props;
  const before = useRef<Backups>(undefined);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (system === undefined) {
      return;
    }
    const last = before.current;
    before.current = system;
    const moves = ({ backupNow, backups }: Backups): boolean =>
      (backups.runningSince ?? backupNow.waitingSince) !== undefined;
    if (last !== undefined && moves(last)) {
      setDone(!moves(system) && system.backups.lastSuccessAt !== last.backups.lastSuccessAt);
    }
  }, [system]);
  return (
    <p
      aria-live="polite"
      className="ek-shell-visually-hidden"
      data-testid="backup-done"
      ref={props.place}
      tabIndex={-1}
    >
      {done ? "Backup done" : undefined}
    </p>
  );
}
