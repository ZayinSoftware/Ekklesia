import {
  type KeyboardEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { placePopover } from "./popover-placement.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";

/** One action in an {@link ActionMenu}. A disabled one is shown, announced as unavailable, and
 * skipped by nothing — so the menu's shape never changes under a keyboard user's fingers. */
export interface ActionMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ShellIconName;
  readonly disabled?: boolean;
  /** It takes something away: drawn in the colour for that, after its words have said it. */
  readonly danger?: boolean;
  /** Draws a divider above this item, to separate kinds of action. */
  readonly separatorBefore?: boolean;
  /** This action moves the item the menu belongs to. Moving an element in the document drops focus
   * from it, so the menu puts focus back on its trigger once the item has moved. */
  readonly movesItem?: boolean;
  readonly testId?: string;
  readonly onSelect: () => void;
}

export interface ActionMenuProps {
  /** The trigger's accessible name, saying what it acts on: "Move Signage", "Presentation actions". */
  readonly label: string;
  readonly items: readonly ActionMenuItem[];
  /** While true — something is being saved — the menu does not open. The trigger stays focusable
   * (`aria-disabled`, not `disabled`), so a keyboard user's place is never lost. */
  readonly disabled?: boolean;
  readonly testId?: string;
}

/**
 * A product-owned menu of actions on one item (ADR 0067) — never browser UI — following the WAI-ARIA
 * menu button pattern exactly as the account menu does (ADR 0058): the trigger says it opens a menu
 * and whether it is open; opening moves focus to the first item (or the last, from ArrowUp); the
 * arrows, Home, and End move; Enter or Space chooses; Escape closes it and returns focus to the
 * trigger; Tab or a press outside closes it.
 *
 * Choosing an action closes the menu and returns focus to its trigger, which travels with its item.
 * So a keyboard user can choose **Move down** again and again and stay on the thing they are moving.
 * The list is an overlay, `position: fixed` against the window and placed from its trigger's
 * rectangle ({@link placePopover}): below the trigger when there is room, above it when the bottom
 * of the window would clip it, and otherwise held to the room there is and scrolled within itself.
 * So opening it never makes the page taller or wider, never moves what is beneath it, and never asks
 * anyone to scroll the page to reach an action. It follows its trigger as the page scrolls or the
 * window changes size, and it stays in the DOM beside its trigger, so it keeps its theme and works
 * inside a dialog, a drawer, or a scrolled page.
 */
export function ActionMenu(props: ActionMenuProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [initialFocus, setInitialFocus] = useState<"first" | "last">("first");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();
  const triggerId = useId();
  // One ref per item, however many there are this time.
  itemRefs.current.length = props.items.length;
  const refocus = useRef(false);

  // After an action that moved this menu's item, focus goes back to the trigger, wherever it now is.
  useLayoutEffect(() => {
    if (refocus.current) {
      refocus.current = false;
      triggerRef.current?.focus();
    }
  });

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const openMenu = (focus: "first" | "last"): void => {
    setInitialFocus(focus);
    setOpen(true);
  };

  // Placed before it is painted, and again whenever the page scrolls or the window resizes, so it
  // never appears anywhere but beside its trigger. A scroll of the list itself moves nothing.
  useLayoutEffect(() => {
    const list = listRef.current;
    const trigger = triggerRef.current;
    const owner = list?.ownerDocument;
    const view = owner?.defaultView;
    if (!open || !list || !trigger || !owner || !view) {
      return;
    }
    const place = (): void => {
      const { width } = list.getBoundingClientRect();
      // Its whole height, even while it is held shorter: measured without releasing the limit, so a
      // list someone has scrolled keeps its place.
      const height = list.scrollHeight + list.offsetHeight - list.clientHeight;
      const placement = placePopover(
        trigger.getBoundingClientRect(),
        { height, width },
        // The window less any scrollbar, where the browser lays one out.
        {
          height: owner.documentElement.clientHeight || view.innerHeight,
          width: owner.documentElement.clientWidth || view.innerWidth,
        },
      );
      list.style.left = `${placement.left}px`;
      list.style.top = `${placement.top}px`;
      list.style.maxHeight = placement.maxHeight === undefined ? "" : `${placement.maxHeight}px`;
      list.dataset.placement = placement.side;
      if (placement.maxHeight === undefined) {
        delete list.dataset.constrained;
      } else {
        list.dataset.constrained = "";
      }
    };
    const onScroll = (event: Event): void => {
      if (event.target !== list) {
        place();
      }
    };
    place();
    owner.addEventListener("scroll", onScroll, { capture: true, passive: true });
    view.addEventListener("resize", place);
    return () => {
      owner.removeEventListener("scroll", onScroll, { capture: true });
      view.removeEventListener("resize", place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null);
    (initialFocus === "last" ? items.at(-1) : items[0])?.focus();
  }, [initialFocus, open]);

  useEffect(() => {
    const owner = wrapperRef.current?.ownerDocument;
    if (!open || !owner) {
      return;
    }
    const dismiss = (event: Event): void => {
      if (!(event.target instanceof Node) || !wrapperRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    owner.addEventListener("pointerdown", dismiss);
    return () => owner.removeEventListener("pointerdown", dismiss);
  }, [open]);

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null);
    const index = items.indexOf(event.target as HTMLButtonElement);
    const focusAt = (next: number): void => {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "ArrowDown") {
      focusAt(index + 1);
    } else if (event.key === "ArrowUp") {
      focusAt(index - 1);
    } else if (event.key === "Home") {
      focusAt(0);
    } else if (event.key === "End") {
      focusAt(items.length - 1);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="ek-shell-action-menu" ref={wrapperRef}>
      <button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-disabled={props.disabled ? true : undefined}
        aria-label={props.label}
        className="ek-button ek-focusable ek-button--quiet ek-icon-button ek-shell-action-menu__trigger"
        data-testid={props.testId}
        id={triggerId}
        onClick={() => {
          if (props.disabled) {
            return;
          }
          if (open) {
            close(false);
          } else {
            openMenu("first");
          }
        }}
        onKeyDown={(event) => {
          if (props.disabled) {
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            openMenu("first");
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            openMenu("last");
          }
        }}
        ref={triggerRef}
        type="button"
      >
        <ShellIcon name="moreActions" />
      </button>
      {open ? (
        <div
          aria-labelledby={triggerId}
          className="ek-shell-action-menu__list"
          data-testid={props.testId === undefined ? undefined : `${props.testId}-menu`}
          id={menuId}
          onKeyDown={onMenuKeyDown}
          ref={listRef}
          role="menu"
        >
          {props.items.map((item, index) => (
            <button
              aria-disabled={item.disabled ? true : undefined}
              className="ek-button ek-focusable ek-button--quiet ek-shell-menu__item"
              data-danger={item.danger ? "" : undefined}
              data-separator-before={item.separatorBefore ? "" : undefined}
              data-testid={item.testId}
              key={item.id}
              onClick={() => {
                if (item.disabled) {
                  return;
                }
                close(true);
                refocus.current = item.movesItem === true;
                item.onSelect();
              }}
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              role="menuitem"
              tabIndex={-1}
              type="button"
            >
              {item.icon === undefined ? undefined : <ShellIcon name={item.icon} />}
              <span className="ek-shell-nav-item__label">{item.label}</span>
            </button>
          ))}
        </div>
      ) : undefined}
    </div>
  );
}
