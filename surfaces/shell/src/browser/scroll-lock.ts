/**
 * Keeps the page behind a modal surface — the phone navigation drawer — from scrolling while the
 * surface is open (ADR 0065), and puts everything back exactly when it closes.
 *
 * Three things together, because no one of them is enough on iOS Safari:
 *
 * - **The root stops scrolling.** `overflow: hidden` on `<html>` and `<body>` ends wheel, keyboard,
 *   and scrollbar scrolling everywhere, and on current iOS Safari touch scrolling too. The page's
 *   scroll position is kept in place, not reset, so nothing jumps: the drawer opens over the page
 *   exactly where it was. (`position: fixed` on the body, the older iOS workaround, moves the page
 *   and its sticky header, which shows through the backdrop as a jump.)
 * - **Touches outside the drawer go nowhere.** A non-passive `touchmove` listener cancels every
 *   move that starts outside the region that may scroll, and every move inside it that would only
 *   overscroll it — past its top or bottom. That is what keeps an older iOS, which ignores the
 *   root's `overflow`, from scrolling the page behind, and what stops pull-to-refresh.
 * - **Overscroll does not chain.** `overscroll-behavior: none` on the root, only while locked, so the
 *   page cannot rubber-band or refresh; the region itself carries `overscroll-behavior: contain` in
 *   the stylesheet. When the drawer is closed, nothing here is set and the page behaves normally,
 *   pull-to-refresh included.
 *
 * Everything is reached through the document it is given; the shell touches no browser global. The
 * returned function undoes exactly what was done, restoring the inline styles that were there
 * before, and — unless the drawer closed because a new page is opening, which starts at its own top
 * — the scroll position too.
 */

export type ScrollLockRelease = (options?: { readonly restoreScroll?: boolean }) => void;

const LOCKED_PROPERTIES = ["overflow", "overscroll-behavior"] as const;

interface SavedStyles {
  readonly element: HTMLElement;
  readonly values: readonly (readonly [string, string, string])[];
}

function save(element: HTMLElement): SavedStyles {
  return {
    element,
    values: LOCKED_PROPERTIES.map(
      (property) =>
        [
          property,
          element.style.getPropertyValue(property),
          element.style.getPropertyPriority(property),
        ] as const,
    ),
  };
}

function restore(saved: SavedStyles): void {
  for (const [property, value, priority] of saved.values) {
    if (value === "") {
      saved.element.style.removeProperty(property);
    } else {
      saved.element.style.setProperty(property, value, priority);
    }
  }
}

/** Whether `element` can scroll any further in the direction of a finger moving by `deltaY` (a
 * positive delta is the finger moving down, which scrolls the content up, towards its top). */
function canScroll(element: HTMLElement, deltaY: number): boolean {
  if (element.scrollHeight <= element.clientHeight) {
    return false;
  }
  return deltaY > 0
    ? element.scrollTop > 0
    : element.scrollTop + element.clientHeight < element.scrollHeight;
}

/**
 * Locks `document`'s scrolling. `scrollRegion`, when given, is the one element inside the modal
 * surface that may still scroll by touch.
 */
export function lockDocumentScroll(
  document: Document,
  scrollRegion?: HTMLElement | null,
): ScrollLockRelease {
  const view = document.defaultView;
  const root = document.documentElement;
  const body = document.body;
  const scrollX = view?.scrollX ?? 0;
  const scrollY = view?.scrollY ?? 0;
  const saved = [save(root), save(body)];

  for (const element of [root, body]) {
    element.style.setProperty("overflow", "hidden");
    element.style.setProperty("overscroll-behavior", "none");
  }

  let lastY: number | undefined;
  const onTouchStart = (event: TouchEvent): void => {
    lastY = event.touches[0]?.clientY;
  };
  const onTouchMove = (event: TouchEvent): void => {
    if (event.touches.length !== 1) {
      // Pinch zoom stays the browser's: locking scroll never takes zoom away.
      return;
    }
    const y = event.touches[0]?.clientY;
    const deltaY = y === undefined || lastY === undefined ? 0 : y - lastY;
    lastY = y;
    const target = event.target;
    const inside =
      scrollRegion !== undefined &&
      scrollRegion !== null &&
      target instanceof Node &&
      scrollRegion.contains(target);
    if (!inside || !canScroll(scrollRegion, deltaY)) {
      if (event.cancelable) {
        event.preventDefault();
      }
    }
  };
  document.addEventListener("touchstart", onTouchStart, { passive: true });
  document.addEventListener("touchmove", onTouchMove, { passive: false });

  let released = false;
  return (options = {}) => {
    if (released) {
      return;
    }
    released = true;
    document.removeEventListener("touchstart", onTouchStart);
    document.removeEventListener("touchmove", onTouchMove);
    for (const entry of saved) {
      restore(entry);
    }
    const restoreScroll = options.restoreScroll ?? true;
    if (restoreScroll && view !== null && (view.scrollX !== scrollX || view.scrollY !== scrollY)) {
      view.scrollTo({ behavior: "instant", left: scrollX, top: scrollY });
    }
  };
}
