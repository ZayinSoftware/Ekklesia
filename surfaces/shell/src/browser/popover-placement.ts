/** The space a popover keeps from its trigger, and from the edges of the window. */
const GAP_PX = 4;
const MARGIN_PX = 8;
/** The least a constrained popover is given, so a trigger squeezed against a window edge still
 * opens a menu someone can scroll, rather than a sliver. */
const MIN_HEIGHT_PX = 120;

export interface PopoverRect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export interface PopoverSize {
  readonly width: number;
  readonly height: number;
}

export interface PopoverPlacement {
  /** Viewport coordinates, for a `position: fixed` popover. */
  readonly top: number;
  readonly left: number;
  readonly side: "below" | "above";
  /** Set when neither side has room for the whole popover: it is held to this height and scrolls
   * itself, so the page never has to. */
  readonly maxHeight: number | undefined;
}

/**
 * Where a popover opens beside its trigger, inside the window (ADR 0067).
 *
 * Below the trigger when it fits there; above it when the bottom of the window would clip it and the
 * top would not; otherwise on whichever side has more room, constrained to that room. Its end edge
 * lines up with the trigger's, moved inward as far as the window's edges need. The popover is drawn
 * over the page, so placing it never changes how large the page is.
 */
export function placePopover(
  trigger: PopoverRect,
  popover: PopoverSize,
  viewport: PopoverSize,
): PopoverPlacement {
  const below = viewport.height - MARGIN_PX - (trigger.bottom + GAP_PX);
  const above = trigger.top - GAP_PX - MARGIN_PX;
  const fullHeight = Math.max(0, viewport.height - 2 * MARGIN_PX);
  const clampTop = (top: number, height: number): number =>
    Math.min(Math.max(top, MARGIN_PX), Math.max(MARGIN_PX, viewport.height - MARGIN_PX - height));
  const left = Math.max(
    MARGIN_PX,
    Math.min(trigger.right - popover.width, viewport.width - MARGIN_PX - popover.width),
  );

  if (popover.height <= below) {
    return { left, maxHeight: undefined, side: "below", top: trigger.bottom + GAP_PX };
  }
  if (popover.height <= above) {
    return {
      left,
      maxHeight: undefined,
      side: "above",
      top: trigger.top - GAP_PX - popover.height,
    };
  }
  const side = below >= above ? "below" : "above";
  const maxHeight = Math.min(
    fullHeight,
    Math.max(side === "below" ? below : above, Math.min(popover.height, MIN_HEIGHT_PX)),
  );
  const top = side === "below" ? trigger.bottom + GAP_PX : trigger.top - GAP_PX - maxHeight;
  return { left, maxHeight, side, top: clampTop(top, maxHeight) };
}
