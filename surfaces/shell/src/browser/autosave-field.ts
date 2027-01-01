import { useContext, useEffect, useRef, useState } from "react";
import type { EkklesiaHostConfig } from "../host-protocol.js";
import type { InstallationFailure, InstallationSettings } from "../installation-protocol.js";
import {
  type ActionFailure,
  actionFailure,
  type FailureCopy,
  failureOf,
  type IdentityAction,
} from "./identity-settings.js";
import { ServerReturnContext, type Standing } from "./server-return.js";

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
 * - **Only for whoever picked it.** Every save says whom it is from, and the server takes it from nobody else, whoever
 *   is signed in by the time it arrives. Before a pick that waited goes out by itself, and before a page that is gone
 *   takes an answer over, the server is asked who is signed in. When that is someone else, neither happens. When the
 *   server was away since, or doesn't say, the pick stays with Retry; of a page that is gone, the foot of the one the
 *   owner is on says that a change may not be saved. While it doesn't say, no answer is shown either.
 * - **The state shows beside the choice:** Saving, then Saved with Undo, which puts back what was
 *   stored before. A Saved is shown only while the settings are still at the revision it made.
 * - **A refusal keeps the pick on screen** with Retry, as DESIGN §7.6 asks: the server said nothing
 *   changed. A pick made while the refused one was on its way is still sent after it. A refusal of
 *   the value itself, which the server would make again, is `refused` instead, with the field's own
 *   words for it (`refusal`) and no Retry: the owner changes the value.
 * - **Any other failure** follows the page's existing rules: when the outcome isn't known, or
 *   someone else changed the settings first, the pick is dropped and `recover` reads the settings
 *   again (once the page is gone too), and `notify` tells the owner while the page shows.
 * - **The server went away before it answered** (ADR 0152 §10): the pick stays, and once the server is back,
 *   with the same owner signed in and the page still there, what is stored is read. If the pick is there, it was saved.
 *   If someone else changed it meanwhile, the owner is told as for any change of someone else's. Otherwise the pick
 *   stays on screen with Retry, and so does one made meanwhile: only the owner sends anything after that.
 */
export type AutosaveStatus<Value> =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | { readonly kind: "saved"; readonly revision: number; readonly undo: Value | undefined }
  | { readonly kind: "failed"; readonly copy: FailureCopy }
  | { readonly kind: "refused"; readonly reason: string };

const NOT_SAVED: FailureCopy = {
  text: "The server went away before this was saved.",
  title: "Not saved yet",
};
const NOT_KNOWN: FailureCopy = {
  text: "The server went away before it said whether this was saved.",
  title: "This may not be saved",
};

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
  readonly config: EkklesiaHostConfig;
  /** Stores a value at the revision it was read at, and answers with the settings after it. Only through the connection
   * it is given: the server takes nothing that goes through it from anyone but whoever picked it. */
  readonly save: (config: EkklesiaHostConfig, revision: number, value: Value) => Promise<View>;
  /** Reads the settings as they are stored, after the server was away. */
  readonly read: () => Promise<View>;
  /** Where `save` sends the value, as `PUT /api/v1/…`. */
  readonly request: string;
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
  /** Whether that one may still go out by itself. */
  const standing = useRef<() => Promise<Standing>>(undefined);
  const sending = useRef(false);
  /** What the server stored and the page doesn't show, because it wasn't known who is signed in: where the next save
   * goes on from. */
  const unseen = useRef<{ readonly value: Value; readonly revision: number }>(undefined);
  /** Aborted once the page is gone. */
  const life = useRef<AbortController>(undefined);
  const serverReturn = useContext(ServerReturnContext);
  const latest = useRef({ options, serverReturn, view });
  useEffect(() => {
    latest.current = { options, serverReturn, view };
  });
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => controller.abort();
  }, []);

  const flush = async (): Promise<void> => {
    const { options: current, serverReturn: returns, view: start } = latest.current;
    const left = life.current?.signal;
    if (sending.current || start === undefined || left === undefined) {
      return;
    }
    sending.current = true;
    const showing = (next: AutosaveStatus<Value>): void => {
      if (!left.aborted) {
        setStatus(next);
      }
    };
    /** Whatever was picked goes with whoever picked it. */
    const drop = (): void => {
      wanted.current = undefined;
      if (!left.aborted) {
        setPick(undefined);
      }
      showing({ kind: "idle" });
    };
    /** Only the owner sends it from here. */
    const wait = (copy: FailureCopy): void => {
      showing({ copy, kind: "failed" });
      if (left.aborted) {
        wanted.current = undefined;
        returns?.unsent(current.request);
      }
    };
    const stands = async (): Promise<Standing> => (await standing.current?.()) ?? "goes-on";
    const own = returns?.mine(current.config) ?? current.config;
    const shown = current.field(start);
    let { revision, value: stored } =
      unseen.current !== undefined && unseen.current.revision > shown.revision
        ? unseen.current
        : shown;
    const before = stored;
    let sent = 0;
    // Saves the server made in this run: none, and there is nothing to call Saved.
    let made = 0;
    try {
      while (wanted.current !== undefined && wanted.current !== stored) {
        const value = wanted.current;
        showing({ kind: "saving" });
        try {
          sent += 1;
          const next = await current.save(own, revision, value);
          made += 1;
          const goes = wanted.current !== value || left.aborted ? await stands() : "goes-on";
          if (goes === "other") {
            drop();
            return;
          }
          const now = current.field(next);
          ({ revision, value: stored } = now);
          if (goes === "unknown") {
            unseen.current = now;
          } else {
            current.adopt(next);
          }
          // Saved, even if the server keeps it spelled another way: never sent again.
          if (wanted.current === value) {
            wanted.current = undefined;
          } else if (goes === "unknown" || (goes === "waits" && wanted.current !== stored)) {
            wait(NOT_SAVED);
            return;
          }
        } catch (caught) {
          const answer = failureOf(caught);
          let failure = actionFailure(answer, current.action);
          // Of a page that is gone, whoever sent it is told at the foot of the one they are on.
          const missed =
            failure.uncertain && !left.aborted ? returns?.missed(current.request) : undefined;
          if (missed !== undefined) {
            const found = await missed.read(current.read, left);
            const theirs = found.kind === "read" ? current.field(found.view) : undefined;
            const kept = theirs?.value === value;
            missed.settled(kept);
            if (found.kind === "left" || found.kind === "other") {
              drop();
              return;
            }
            if (found.kind === "read") {
              current.adopt(found.view);
            }
            if (theirs !== undefined && kept) {
              made += 1;
              ({ revision, value: stored } = theirs);
              if (wanted.current === value) {
                continue;
              }
            }
            if (theirs === undefined || kept || theirs.revision === revision) {
              // One picked meanwhile waits for the owner as well.
              showing({ copy: theirs === undefined ? NOT_KNOWN : NOT_SAVED, kind: "failed" });
              return;
            }
            failure = actionFailure({ code: "INSTALLATION_CHANGED", status: 409 }, current.action);
          }
          if (failure.uncertain || failure.reload) {
            wanted.current = undefined;
            if (!left.aborted) {
              setPick(undefined);
              setStatus({ kind: "idle" });
              current.notify(failure);
            }
            current.recover(failure);
            return;
          }
          // The server refused this value and changed nothing. A newer pick made meanwhile is
          // still sent, at the same revision, even once the page is gone; only the newest pick's
          // own refusal stops here, with Retry. One that went out by itself may be refused because
          // someone else signed in right before it arrived.
          const newer = wanted.current !== value;
          const goes = newer || sent > 1 ? await stands() : undefined;
          if (goes === "other") {
            drop();
            return;
          }
          if (newer) {
            if (goes === "goes-on") {
              continue;
            }
            wait(NOT_SAVED);
            return;
          }
          const reason = current.refusal?.(answer);
          showing(
            reason === undefined ? { copy: failure, kind: "failed" } : { kind: "refused", reason },
          );
          return;
        }
      }
      wanted.current = undefined;
      if (!left.aborted) {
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
    standing.current = serverReturn?.picked();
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
