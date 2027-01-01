import { useCallback, useEffect, useRef, useState } from "react";
import type { AutosaveStatus } from "./autosave-field.js";

/** What a change the server refused means for the choice that asked for it. */
export type ChoiceRefusal =
  /** The value itself can't be used, said beside the control; choosing it again won't help. */
  | { readonly kind: "refused"; readonly reason: string }
  /** Not known to have happened; the choice stays, with Retry. */
  | { readonly kind: "failed"; readonly text: string }
  /** The choice no longer exists: what is stored is shown again, with the reason beside it. */
  | { readonly kind: "gone"; readonly reason: string };

export interface SavedChoice<Value> {
  /** What the control shows: the choice while it is on its way or was refused, else what is stored. */
  readonly value: Value;
  readonly status: AutosaveStatus<Value>;
  readonly choose: (value: Value) => void;
  readonly retry: () => void;
}

/**
 * One thing about a device that saves as soon as it is chosen, with no Save button (DESIGN.md §2.8 and
 * §7.6), as `useAutosavedField` does for the church's settings: one request at a time, only the newest
 * choice sent after it, and Saved only once the server has stored it, with Undo. A device has no
 * revisions, so the last change to arrive is the one kept, whoever made it.
 *
 * **A request that failed may still have been stored,** its answer lost on the way back. So the choice
 * is read back, and is Saved if the server has it. Until the server has answered again, what was stored
 * before is not known to be there still: the newest choice is always sent, the old value included.
 *
 * `save` and `reread` show what they find themselves (`SharedDevices.adopt`) before they resolve.
 */
export function useSavedChoice<Value extends string>(options: {
  readonly stored: Value;
  /** Whether what was stored before can be put back. */
  readonly undoable: boolean;
  /** Stores a value, and answers with it as the server keeps it. */
  readonly save: (value: Value) => Promise<Value>;
  /** Reads what the server has now, or nothing when it can't be read. */
  readonly reread: () => Promise<Value | undefined>;
  readonly refusal: (error: unknown, value: Value) => ChoiceRefusal;
}): SavedChoice<Value> {
  const [pick, setPick] = useState<Value | undefined>(undefined);
  const [status, setStatus] = useState<AutosaveStatus<Value>>({ kind: "idle" });
  /** What the last save stored. Saved is only said of that. */
  const [saved, setSaved] = useState<Value | undefined>(undefined);
  const wanted = useRef<Value | undefined>(undefined);
  const sending = useRef(false);
  /** Whether a change failed without the server saying it refused it, and none has succeeded since. */
  const unsure = useRef(false);
  const alive = useRef(true);
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const flush = useCallback(async (): Promise<void> => {
    if (sending.current) {
      return;
    }
    sending.current = true;
    const { stored: before, undoable } = latest.current;
    let stored = before;
    let kept: Value | undefined;
    const settle = (next: AutosaveStatus<Value>, keepPick: boolean): void => {
      if (alive.current) {
        setStatus(next);
        if (!keepPick) {
          setPick(undefined);
        }
      }
    };
    try {
      while (wanted.current !== undefined && (unsure.current || wanted.current !== stored)) {
        const value = wanted.current;
        if (alive.current) {
          setStatus({ kind: "saving" });
        }
        try {
          kept = await latest.current.save(value);
          stored = value;
          unsure.current = false;
        } catch (error) {
          const refusal = latest.current.refusal(error, value);
          if (refusal.kind === "failed") {
            unsure.current = true;
            if (wanted.current === value && (await latest.current.reread()) === value) {
              kept = value;
              stored = value;
              unsure.current = false;
              continue;
            }
          }
          // A newer choice made meanwhile is still sent; only the newest one's refusal stops here.
          if (wanted.current !== value) {
            continue;
          }
          if (refusal.kind === "failed") {
            const copy = { text: refusal.text, title: "Failed to save" };
            settle({ copy, kind: "failed" }, true);
          } else {
            settle({ kind: "refused", reason: refusal.reason }, refusal.kind === "refused");
          }
          if (refusal.kind === "gone") {
            wanted.current = undefined;
          }
          return;
        }
      }
      wanted.current = undefined;
      if (kept === undefined || stored === before) {
        settle({ kind: "idle" }, false);
      } else {
        if (alive.current) {
          setSaved(kept);
        }
        settle({ kind: "saved", revision: 0, undo: undoable ? before : undefined }, false);
      }
    } finally {
      sending.current = false;
    }
  }, []);

  const choose = useCallback(
    (value: Value) => {
      wanted.current = value;
      setPick(value);
      void flush();
    },
    [flush],
  );
  const retry = useCallback(() => {
    if (wanted.current !== undefined) {
      void flush();
    }
  }, [flush]);

  return {
    choose,
    retry,
    // Changed since, here or elsewhere: what the page shows is no longer what this saved.
    status: status.kind === "saved" && options.stored !== saved ? { kind: "idle" } : status,
    value: pick ?? options.stored,
  };
}
