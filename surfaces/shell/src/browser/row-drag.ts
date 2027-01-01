import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

/** A row being dragged: which one, by which pointer, and where it would land if let go now. */
export interface RowDrag<Target> {
  readonly id: string;
  readonly pointerId: number;
  readonly target: Target | undefined;
}

export interface RowDragOptions<Target> {
  readonly disabled: boolean;
  /** Where a row let go over this element, at this height in the window, would land. */
  readonly locate: (element: Element | null, y: number) => Target | undefined;
  readonly sameTarget: (left: Target, right: Target) => boolean;
  readonly onDrop: (id: string, target: Target) => void;
}

/** What a drag handle's element carries. */
export type RowDragHandleProps = ReturnType<ReturnType<typeof useRowDrag>["handleProps"]>;

/** How close to the top or bottom of what scrolls a drag scrolls it, and how fast. */
const AUTOSCROLL_EDGE_PX = 56;
const AUTOSCROLL_STEP_PX = 12;

/** The nearest thing around a handle that scrolls on its own, such as a long dialog; the page
 * otherwise. */
function scrollerAround(handle: HTMLElement): HTMLElement | undefined {
  const owner = handle.ownerDocument;
  for (
    let element = handle.parentElement;
    element !== null && element !== owner.body && element !== owner.documentElement;
    element = element.parentElement
  ) {
    const overflow = owner.defaultView?.getComputedStyle(element).overflowY;
    if (
      (overflow === "auto" || overflow === "scroll") &&
      element.scrollHeight > element.clientHeight
    ) {
      return element;
    }
  }
  return undefined;
}

/**
 * Pointer dragging for the drag handles of a list — mouse, pen, and touch alike, through Pointer
 * Events rather than HTML5 drag and drop, which phones do not support. The handle captures the
 * pointer, so the drag follows the finger anywhere on the page; where it would land is read from what
 * is under the pointer, for the list to show as a line; what the list scrolls in scrolls when the
 * pointer nears its top or bottom. Nothing is saved until the pointer is released over a place it can
 * go. Escape, or a cancelled touch, puts everything back, and closes nothing around it.
 *
 * The handle is for pointers only and is hidden from assistive technology: a menu beside it does
 * everything a drag can, from the keyboard and a screen reader.
 */
export function useRowDrag<Target>(options: RowDragOptions<Target>) {
  const [drag, setDrag] = useState<RowDrag<Target> | undefined>(undefined);
  const dragRef = useRef<RowDrag<Target> | undefined>(undefined);
  const point = useRef<{ x: number; y: number } | undefined>(undefined);
  const ownerRef = useRef<Document | undefined>(undefined);
  const scrollerRef = useRef<HTMLElement | undefined>(undefined);
  const latest = useRef(options);
  latest.current = options;

  const update = useCallback((next: RowDrag<Target> | undefined) => {
    dragRef.current = next;
    setDrag(next);
  }, []);

  const retarget = useCallback(() => {
    const current = dragRef.current;
    const owner = ownerRef.current;
    if (!current || !point.current || !owner || typeof owner.elementFromPoint !== "function") {
      return;
    }
    const { x, y } = point.current;
    const target = latest.current.locate(owner.elementFromPoint(x, y), y);
    const same =
      target === current.target ||
      (target !== undefined &&
        current.target !== undefined &&
        latest.current.sameTarget(target, current.target));
    if (!same) {
      update({ ...current, target });
    }
  }, [update]);

  const finish = useCallback(
    (commit: boolean) => {
      const current = dragRef.current;
      update(undefined);
      point.current = undefined;
      scrollerRef.current = undefined;
      if (commit && current?.target !== undefined) {
        latest.current.onDrop(current.id, current.target);
      }
    },
    [update],
  );

  // While dragging: scroll near the edges, and let Escape put everything back.
  const dragging = drag !== undefined;
  useEffect(() => {
    const owner = ownerRef.current;
    const view = owner?.defaultView;
    if (!dragging || !owner || !view) {
      return;
    }
    let frame = 0;
    const scrollBy = (delta: number): void => {
      (scrollerRef.current ?? view).scrollBy?.(0, delta);
      retarget();
    };
    const step = (): void => {
      const y = point.current?.y;
      if (y !== undefined) {
        const box = scrollerRef.current?.getBoundingClientRect();
        if (y < (box?.top ?? 0) + AUTOSCROLL_EDGE_PX) {
          scrollBy(-AUTOSCROLL_STEP_PX);
        } else if (y > (box?.bottom ?? view.innerHeight) - AUTOSCROLL_EDGE_PX) {
          scrollBy(AUTOSCROLL_STEP_PX);
        }
      }
      frame = view.requestAnimationFrame?.(step) ?? 0;
    };
    frame = view.requestAnimationFrame?.(step) ?? 0;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        // Taken before anything around the list sees it, so the dialog a list is in stays open.
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }
    };
    owner.addEventListener("keydown", onKey, { capture: true });
    return () => {
      view.cancelAnimationFrame?.(frame);
      owner.removeEventListener("keydown", onKey, { capture: true });
    };
  }, [dragging, finish, retarget]);

  const handleProps = (id: string) => ({
    onLostPointerCapture: () => {
      if (dragRef.current) {
        finish(false);
      }
    },
    onPointerCancel: () => finish(false),
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (
        options.disabled ||
        dragRef.current ||
        (event.pointerType === "mouse" && event.button !== 0)
      ) {
        return;
      }
      event.preventDefault();
      ownerRef.current = event.currentTarget.ownerDocument;
      scrollerRef.current = scrollerAround(event.currentTarget);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      point.current = { x: event.clientX, y: event.clientY };
      update({ id, pointerId: event.pointerId, target: undefined });
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (dragRef.current?.pointerId !== event.pointerId) {
        return;
      }
      point.current = { x: event.clientX, y: event.clientY };
      retarget();
    },
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
      if (dragRef.current?.pointerId !== event.pointerId) {
        return;
      }
      point.current = { x: event.clientX, y: event.clientY };
      retarget();
      finish(true);
    },
  });

  return { drag, handleProps };
}

/** The gap a row under the pointer stands for: before it above its middle, after it below. */
export function gapAtRow(row: HTMLElement, index: number, y: number): number {
  const box = row.getBoundingClientRect();
  return y < box.top + box.height / 2 ? index : index + 1;
}
