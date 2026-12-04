import {
  createContext,
  type FocusEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Toast } from "./feedback.js";

/** The four severities a toast can carry. `danger` is an error. */
export type ToastTone = "success" | "info" | "warning" | "danger";

export interface ToastOptions {
  readonly tone?: ToastTone;
  /** What happened, in a few words. Also names the toast's dismiss control. */
  readonly title: string;
  readonly description?: string;
  /**
   * How long it stays, in milliseconds, or `"persistent"` to stay until dismissed. Defaults by
   * severity: an error stays until dismissed; anything else lasts long enough to read, and never
   * less than three seconds (DESIGN.md §7.4).
   */
  readonly duration?: number | "persistent";
}

export interface ToastApi {
  /** Shows a toast and returns its id. An identical toast already showing is refreshed instead. */
  show(options: ToastOptions): string;
  dismiss(id: string): void;
}

/** DESIGN.md §7.4's floor: no toast disappears in under about three seconds. */
export const TOAST_MINIMUM_DURATION_MS = 3000;
const DEFAULT_DURATION_MS: Readonly<Record<Exclude<ToastTone, "danger">, number>> = Object.freeze({
  info: 4000,
  success: 4000,
  warning: 6000,
});
const READING_MS_PER_CHARACTER = 50;
const LONGEST_TIMED_DURATION_MS = 12_000;
const DEFAULT_MAX_VISIBLE = 3;

/**
 * How long a toast stays: its requested or default duration, but never less than it takes to read.
 * Longer messages stay longer, up to a ceiling; an error stays until dismissed unless its caller
 * deliberately gives it a duration (a routine validation error, say).
 */
export function toastDuration(options: ToastOptions): number | "persistent" {
  const tone = options.tone ?? "info";
  const requested =
    options.duration ?? (tone === "danger" ? "persistent" : DEFAULT_DURATION_MS[tone]);
  if (requested === "persistent") {
    return "persistent";
  }
  const characters = options.title.length + (options.description?.length ?? 0);
  const readingTime = Math.min(
    LONGEST_TIMED_DURATION_MS,
    TOAST_MINIMUM_DURATION_MS + characters * READING_MS_PER_CHARACTER,
  );
  return Math.max(TOAST_MINIMUM_DURATION_MS, requested, readingTime);
}

interface ToastRecord {
  readonly id: string;
  readonly tone: ToastTone;
  readonly title: string;
  readonly description?: string;
  readonly duration: number | "persistent";
  readonly key: string;
}

/** A running or paused countdown. `remaining` is what is left when it was last started. */
interface ToastTimer {
  handle: ReturnType<typeof setTimeout> | undefined;
  remaining: number;
  started: number;
}

const ToastContext = createContext<ToastApi | null>(null);

/**
 * The toast API of the nearest {@link ToastProvider}. Throws outside one, because a toast shown
 * nowhere is a silent failure.
 */
export function useToasts(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) {
    throw new Error("useToasts must be used inside a ToastProvider.");
  }
  return api;
}

export interface ToastProviderProps {
  readonly children?: ReactNode;
  /** Names the notification region for assistive technology. */
  readonly label?: string;
  /** How many non-error toasts show at once. Errors are never displaced to make room. */
  readonly maxVisible?: number;
}

/**
 * The toast system of one React tree (ADR 0059): a top-center region and the queue behind it.
 *
 * **Per tree, never a package singleton.** A module mounts in its own isolated root (ADR 0040) with
 * its own React tree; a module-level store shared through this package would be mutable state
 * reaching across every artifact on the page. Each provider owns its toasts, its timers, and its
 * region, and is torn down with its tree — every timer with it.
 *
 * **Calm under load.** At most `maxVisible` routine toasts show; the oldest routine one makes room.
 * An error is never displaced by a routine toast, and stays until dismissed by default. Showing a
 * toast identical to one already visible refreshes it rather than stacking a copy. Newest is on top.
 *
 * **Readable and accessible.** Timers pause while the pointer is over the region or focus is inside
 * it (WCAG 2.2 §2.2.1). The region's two live regions are mounted before any toast arrives, so
 * assistive technology announces what is added: routine toasts politely, errors assertively. Every
 * toast has a dismiss control named for it, and Escape on a focused toast dismisses it; when the
 * last one goes, focus returns to where it was before it entered the region.
 */
export function ToastProvider(props: ToastProviderProps): ReactElement {
  const maxVisible = Math.max(1, props.maxVisible ?? DEFAULT_MAX_VISIBLE);
  const [toasts, setToasts] = useState<readonly ToastRecord[]>([]);
  // The synchronous source of truth: `show` must know at once whether a toast is a duplicate and
  // what its id is, which a state updater (run later, during render) cannot tell it.
  const current = useRef<readonly ToastRecord[]>([]);
  const commit = useCallback((next: readonly ToastRecord[]) => {
    current.current = next;
    setToasts(next);
  }, []);
  const timers = useRef(new Map<string, ToastTimer>());
  const paused = useRef(false);
  const nextId = useRef(0);
  const focusBeforeRegion = useRef<HTMLElement | null>(null);
  const regionRef = useRef<HTMLDivElement | null>(null);

  const clearTimer = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer?.handle !== undefined) {
      clearTimeout(timer.handle);
    }
    timers.current.delete(id);
  }, []);

  const dismiss = useCallback(
    (id: string) => {
      clearTimer(id);
      if (current.current.some((toast) => toast.id === id)) {
        commit(current.current.filter((toast) => toast.id !== id));
      }
    },
    [clearTimer, commit],
  );

  const startTimer = useCallback(
    (id: string, remaining: number) => {
      const existing = timers.current.get(id);
      if (existing?.handle !== undefined) {
        clearTimeout(existing.handle);
      }
      const timer: ToastTimer = { handle: undefined, remaining, started: Date.now() };
      if (!paused.current) {
        timer.handle = setTimeout(() => dismiss(id), remaining);
      }
      timers.current.set(id, timer);
    },
    [dismiss],
  );

  const show = useCallback(
    (options: ToastOptions): string => {
      const tone = options.tone ?? "info";
      const duration = toastDuration(options);
      const key = JSON.stringify([tone, options.title, options.description ?? ""]);
      const duplicate = current.current.find((toast) => toast.key === key);
      if (duplicate) {
        // Showing it again restarts its time rather than stacking a copy.
        if (duplicate.duration !== "persistent") {
          startTimer(duplicate.id, duplicate.duration);
        }
        return duplicate.id;
      }
      nextId.current += 1;
      const id = `ek-toast-${nextId.current}`;
      const record: ToastRecord = {
        duration,
        id,
        key,
        title: options.title,
        tone,
        ...(options.description === undefined ? {} : { description: options.description }),
      };
      const next = [record, ...current.current];
      const routine = next.filter((toast) => toast.tone !== "danger");
      const overflow = new Set(routine.slice(maxVisible).map((toast) => toast.id));
      for (const removed of overflow) {
        clearTimer(removed);
      }
      commit(next.filter((toast) => !overflow.has(toast.id)));
      if (duration !== "persistent") {
        startTimer(id, duration);
      }
      return id;
    },
    [clearTimer, commit, maxVisible, startTimer],
  );

  const pause = useCallback(() => {
    if (paused.current) {
      return;
    }
    paused.current = true;
    const now = Date.now();
    for (const timer of timers.current.values()) {
      if (timer.handle !== undefined) {
        clearTimeout(timer.handle);
        timer.handle = undefined;
        timer.remaining = Math.max(0, timer.remaining - (now - timer.started));
      }
    }
  }, []);

  const resume = useCallback(() => {
    if (!paused.current) {
      return;
    }
    paused.current = false;
    for (const [id, timer] of [...timers.current.entries()]) {
      startTimer(id, timer.remaining);
    }
  }, [startTimer]);

  // Every timer dies with the provider.
  useEffect(() => {
    const active = timers.current;
    return () => {
      for (const timer of active.values()) {
        if (timer.handle !== undefined) {
          clearTimeout(timer.handle);
        }
      }
      active.clear();
    };
  }, []);

  const dismissFromRegion = (id: string): void => {
    const remaining = current.current.filter((toast) => toast.id !== id);
    dismiss(id);
    const region = regionRef.current;
    const focusWasInside =
      region !== null &&
      (region.getRootNode() as Document | ShadowRoot).activeElement !== null &&
      region.contains((region.getRootNode() as Document | ShadowRoot).activeElement);
    if (!focusWasInside) {
      return;
    }
    // Keep a keyboard user in the region while toasts remain; otherwise return them to where they
    // were before they entered it, rather than to nowhere.
    if (remaining.length > 0) {
      queueMicrotask(() => {
        region.querySelector<HTMLElement>(".ek-toast__dismiss")?.focus();
      });
    } else {
      const target = focusBeforeRegion.current;
      focusBeforeRegion.current = null;
      resume();
      if (target?.isConnected) {
        target.focus();
      }
    }
  };

  const api = useMemo<ToastApi>(() => ({ dismiss, show }), [dismiss, show]);
  const routine = toasts.filter((toast) => toast.tone !== "danger");
  const errors = toasts.filter((toast) => toast.tone === "danger");

  const renderToast = (toast: ToastRecord): ReactElement => (
    <Toast
      announce={false}
      data-toast-id={toast.id}
      dismissLabel={`Dismiss notification: ${toast.title}`}
      key={toast.id}
      onDismiss={() => dismissFromRegion(toast.id)}
      title={toast.title}
      tone={toast.tone}
    >
      {toast.description}
    </Toast>
  );

  return (
    <ToastContext.Provider value={api}>
      {props.children}
      <section
        aria-label={props.label ?? "Notifications"}
        className="ek-toast-region"
        onBlur={(event: FocusEvent<HTMLElement>) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            resume();
          }
        }}
        onFocus={(event: FocusEvent<HTMLElement>) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            focusBeforeRegion.current =
              event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
          }
          pause();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") {
            return;
          }
          const owner = (event.target as HTMLElement).closest<HTMLElement>("[data-toast-id]");
          const id = owner?.dataset.toastId;
          if (id) {
            event.stopPropagation();
            dismissFromRegion(id);
          }
        }}
        onMouseEnter={pause}
        onMouseLeave={() => {
          const region = regionRef.current;
          const root = region?.getRootNode() as Document | ShadowRoot | undefined;
          if (!region || !root?.activeElement || !region.contains(root.activeElement)) {
            resume();
          }
        }}
        ref={regionRef}
      >
        {/* Errors are announced assertively and listed first, so nothing routine can hide one. */}
        <div aria-live="assertive" className="ek-toast-region__list" role="alert">
          {errors.map(renderToast)}
        </div>
        <div aria-live="polite" className="ek-toast-region__list" role="status">
          {routine.map(renderToast)}
        </div>
      </section>
    </ToastContext.Provider>
  );
}
