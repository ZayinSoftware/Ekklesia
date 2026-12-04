import { type KeyboardEvent, type RefObject, useCallback, useEffect, useRef } from "react";

/** Everything a keyboard can land on. Disabled controls and `tabindex="-1"` are skipped. */
const FOCUSABLE = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/** The focused element as seen from the container's own root: its shadow root inside an isolated
 * module artifact (ADR 0040), where the document would only report the shadow host, or the document. */
function activeWithin(container: HTMLElement): Element | null {
  const root = container.getRootNode() as Document | ShadowRoot;
  return root.activeElement ?? null;
}

function focusableWithin(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => !element.closest("[inert]"),
  );
}

export interface FocusTrapOptions {
  /** Where focus starts when the trap activates. Without one, the container itself. */
  readonly initialFocus?: RefObject<HTMLElement | null>;
}

/**
 * Keeps keyboard focus inside a modal surface while it is open, and puts it back afterwards.
 *
 * - On activation, remembers what had focus and moves focus to `initialFocus` (or the container).
 * - While active, Tab from the last focusable element wraps to the first and Shift+Tab from the
 *   first wraps to the last, so focus cannot walk out into the page behind.
 * - On deactivation or unmount, returns focus to whatever had it before — the control that opened
 *   the surface — if that control is still in the document, without scrolling the page.
 *
 * Returns the `onKeyDown` handler the container must carry. It works inside an isolated module root
 * as well as in a document: it only ever looks inside its own container and at the container's own
 * root node, never at a global. This is the one focus trap ADR 0039 deferred until the platform needed
 * it (ADR 0059); every modal surface in `@ekklesia/ui` uses it.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  options: FocusTrapOptions = {},
): (event: KeyboardEvent<HTMLElement>) => void {
  const { initialFocus } = options;
  const restoreTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!active || !container) {
      return;
    }
    const previous = activeWithin(container);
    restoreTo.current =
      previous && previous !== container.ownerDocument.body && "focus" in previous
        ? (previous as HTMLElement)
        : null;
    (initialFocus?.current ?? container).focus();
    return () => {
      const target = restoreTo.current;
      restoreTo.current = null;
      if (target?.isConnected) {
        // Without scrolling: the control was on screen when it opened the surface, and scrolling it
        // into view again — past a sticky header's scroll padding — would move the page under a
        // person who just closed a dialog (ADR 0065).
        target.focus({ preventScroll: true });
      }
    };
  }, [active, containerRef, initialFocus]);

  return useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const container = containerRef.current;
      if (!active || event.key !== "Tab" || !container) {
        return;
      }
      const focusable = focusableWithin(container);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) {
        event.preventDefault();
        container.focus();
        return;
      }
      const current = activeWithin(container);
      const outside = !(current instanceof Node) || !container.contains(current);
      if (event.shiftKey && (current === first || current === container || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    },
    [active, containerRef],
  );
}
