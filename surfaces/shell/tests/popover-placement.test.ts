import { describe, expect, it } from "vitest";
import { placePopover } from "../src/browser/popover-placement.js";

/**
 * A product menu opens over the page, inside the window, and never makes the page larger
 * (ADR 0067). The rendered behaviour in a real browser — the page's own size unchanged, the whole
 * menu reachable — is proven by the deploy smoke's browser checks; this proves the choice of place.
 */
const WINDOW = { height: 800, width: 1200 };
const MENU = { height: 300, width: 224 };

/** A 40px trigger whose top edge is at `top`, its right edge at x = 1000. */
function triggerAt(top: number) {
  return { bottom: top + 40, left: 960, right: 1000, top };
}

describe("placePopover", () => {
  it("opens below its trigger when there is room, its end edge on the trigger's", () => {
    expect(placePopover(triggerAt(100), MENU, WINDOW)).toEqual({
      left: 1000 - MENU.width,
      maxHeight: undefined,
      side: "below",
      top: 144,
    });
  });

  it("flips above its trigger when the bottom of the window would clip it", () => {
    const placement = placePopover(triggerAt(700), MENU, WINDOW);
    expect(placement.side).toBe("above");
    expect(placement.maxHeight).toBeUndefined();
    expect(placement.top + MENU.height).toBe(700 - 4);
    expect(placement.top).toBeGreaterThanOrEqual(8);
  });

  it("is held to the larger side's room, to scroll itself, when neither side has enough", () => {
    const tall = { height: 900, width: 224 };
    const nearBottom = placePopover(triggerAt(600), tall, WINDOW);
    expect(nearBottom.side).toBe("above");
    expect(nearBottom.maxHeight).toBe(600 - 4 - 8);
    expect(nearBottom.top).toBe(8);

    const nearTop = placePopover(triggerAt(100), tall, WINDOW);
    expect(nearTop.side).toBe("below");
    expect(nearTop.maxHeight).toBe(800 - 8 - 144);
    expect(nearTop.top + (nearTop.maxHeight ?? 0)).toBe(800 - 8);
  });

  it("stays wholly inside a short window, even beside a trigger at its very edge", () => {
    const short = { height: 200, width: 360 };
    for (const top of [-30, 0, 80, 150, 170, 220]) {
      const placement = placePopover({ bottom: top + 40, left: 300, right: 340, top }, MENU, short);
      const height = placement.maxHeight ?? MENU.height;
      expect(placement.top).toBeGreaterThanOrEqual(8);
      expect(placement.top + height).toBeLessThanOrEqual(short.height - 8);
      expect(height).toBeGreaterThan(0);
    }
  });

  it("moves inward from either side of the window rather than past it", () => {
    expect(placePopover({ bottom: 140, left: 0, right: 40, top: 100 }, MENU, WINDOW).left).toBe(8);
    expect(
      placePopover({ bottom: 140, left: 1180, right: 1220, top: 100 }, MENU, WINDOW).left,
    ).toBe(1200 - 8 - MENU.width);
  });
});
