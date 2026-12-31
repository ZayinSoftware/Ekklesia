import { useEffect, useRef, useState } from "react";
import type { InstallationFailure, InstallationSettings } from "../installation-protocol.js";
import {
  type ActionFailure,
  actionFailure,
  type FailureCopy,
  failureOf,
  type IdentityAction,
} from "./identity-settings.js";

/**
 * One church setting that saves as soon as the owner picks it, with no Save button (DESIGN §2.8 and
 * §7.6, issue #296). A choice is complete when it is picked, so each pick is a whole change and
 * applies for everyone at once (PRINCIPLES §13).
 *
 * - **One request at a time.** Each save names the revision the last answer gave. Picks made while one
 *   is on its way are not queued one by one: only the newest is sent after it, so stepping through
 *   the options with the arrow keys sends at most two requests, not one for every option passed.
 * - **Leaving keeps the pick.** A save already under way finishes, and sends the newest pick after it,
 *   even once the page is gone; every answer still reaches the shell through `adopt`.
 * - **The state shows beside the choice:** Saving, then Saved with Undo, which puts back what was
 *   stored before. A Saved is shown only while the settings are still at the revision it made.
 * - **A refusal keeps the pick on screen** with Retry, as DESIGN §7.6 asks: the server said nothing
 *   changed. A pick made while the refused one was on its way is still sent after it. A refusal of
 *   the value itself, which the server would make again, is `refused` instead, with the field's own
 *   words for it (`refusal`) and no Retry: the owner changes the value.
 * - **Any other failure** follows the page's existing rules: when the outcome isn't known, or
 *   someone else changed the settings first, the pick is dropped and `recover` reads the settings
 *   again (once the page is gone too), and `notify` tells the owner while the page shows.
 */
export type AutosaveStatus<Value> =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | { readonly kind: "saved"; readonly revision: number; readonly undo: Value | undefined }
  | { readonly kind: "failed"; readonly copy: FailureCopy }
  | { readonly kind: "refused"; readonly reason: string };

export interface AutosavedField<Value> {
  /** What the control shows: the pick while it is on its way or was refused, else what is stored. */
  readonly value: Value | undefined;
  readonly status: AutosaveStatus<Value>;
  /** The owner picked a value: saved at once, or after the save already on its way. */
  readonly choose: (value: Value) => void;
  /** Sends the refused pick again. */
  readonly retry: () => void;
}

export interface AutosaveFieldOptions<Value, View = InstallationSettings> {
  /** The settings the page shows, or nothing while they are being read. */
  readonly view: View | undefined;
  /** This field's value and revision in a view of the settings. */
  readonly field: (view: View) => {
    readonly value: Value;
    readonly revision: number;
  };
  /** Stores a value at the revision it was read at, and answers with the settings after it. */
  readonly save: (revision: number, value: Value) => Promise<View>;
  /** Which change this is, for the words of a failure (`actionFailure`). */
  readonly action: IdentityAction;
  /** Words for the server's refusal of the value itself, or nothing for any other failure. Only
   * for a field whose value the owner types, which can be refused for what it holds. */
  readonly refusal?: (failure: InstallationFailure) => string | undefined;
  /** The page's `adopt` and `recover` from `useIdentitySettings`: both safe once the page is gone. */
  readonly adopt: (view: View) => void;
  readonly recover: (failure: ActionFailure) => void;
  /** Called only while the page shows, for a failure that drops the pick (see above). */
  readonly notify: (failure: ActionFailure) => void;
}

export function useAutosavedField<Value, View = InstallationSettings>(
  options: AutosaveFieldOptions<Value, View>,
): AutosavedField<Value> {
  const { field, view } = options;
  const [pick, setPick] = useState<Value | undefined>(undefined);
  const [status, setStatus] = useState<AutosaveStatus<Value>>({ kind: "idle" });
  // The newest pick not yet stored; a save under way sends it next.
  const wanted = useRef<Value | undefined>(undefined);
  const sending = useRef(false);
  const alive = useRef(true);
  const latest = useRef({ options, view });
  useEffect(() => {
    latest.current = { options, view };
  });
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const flush = async (): Promise<void> => {
    const { options: current, view: start } = latest.current;
    if (sending.current || start === undefined) {
      return;
    }
    sending.current = true;
    let { revision, value: stored } = current.field(start);
    const before = stored;
    // Saves the server made in this run: none, and there is nothing to call Saved.
    let made = 0;
    try {
      while (wanted.current !== undefined && wanted.current !== stored) {
        const value = wanted.current;
        if (alive.current) {
          setStatus({ kind: "saving" });
        }
        try {
          const next = await current.save(revision, value);
          made += 1;
          current.adopt(next);
          ({ revision, value: stored } = current.field(next));
          // Saved, even if the server keeps it spelled another way: never sent again.
          if (wanted.current === value) {
            wanted.current = undefined;
          }
        } catch (caught) {
          const answer = failureOf(caught);
          const failure = actionFailure(answer, current.action);
          if (failure.uncertain || failure.reload) {
            wanted.current = undefined;
            if (alive.current) {
              setPick(undefined);
              setStatus({ kind: "idle" });
              current.notify(failure);
            }
            current.recover(failure);
            return;
          }
          // The server refused this value and changed nothing. A newer pick made meanwhile is
          // still sent, at the same revision, even once the page is gone; only the newest pick's
          // own refusal stops here, with Retry.
          if (wanted.current !== value) {
            continue;
          }
          const reason = current.refusal?.(answer);
          if (alive.current) {
            setStatus(
              reason === undefined
                ? { copy: failure, kind: "failed" }
                : { kind: "refused", reason },
            );
          }
          return;
        }
      }
      wanted.current = undefined;
      if (alive.current) {
        setPick(undefined);
        setStatus(
          made === 0
            ? { kind: "idle" }
            : { kind: "saved", revision, undo: stored === before ? undefined : before },
        );
      }
    } finally {
      sending.current = false;
    }
  };

  const choose = (value: Value): void => {
    wanted.current = value;
    setPick(value);
    if (!sending.current) {
      void flush();
    }
  };

  const retry = (): void => {
    if (wanted.current !== undefined && !sending.current) {
      void flush();
    }
  };

  const stored = view === undefined ? undefined : field(view);
  const shownStatus: AutosaveStatus<Value> =
    status.kind === "saved" && stored?.revision !== status.revision ? { kind: "idle" } : status;
  return {
    choose,
    retry,
    status: shownStatus,
    // A pick can be `null` (no value at all), so only `undefined` means there is none.
    value: view === undefined ? undefined : pick === undefined ? stored?.value : pick,
  };
}
