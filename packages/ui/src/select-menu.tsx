import {
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { classNames } from "./class-names.js";

/** One choice in a {@link SelectMenu}. */
export interface SelectMenuOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
}

export interface SelectMenuProps<Value extends string> {
  readonly value: Value;
  readonly options: readonly SelectMenuOption<Value>[];
  readonly onChange: (value: Value) => void;
  /** The control's id, so a `Field` label names it. */
  readonly id?: string;
  readonly disabled?: boolean | undefined;
  readonly "aria-describedby"?: string | undefined;
  readonly "aria-invalid"?: boolean | undefined;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/**
 * A single choice from a short list, drawn by Ekklesia rather than the browser.
 *
 * A native `<select>` opens a menu the browser draws itself — a square popup, the platform's own
 * selection colour, an arrow against the edge — that matches neither theme. This is the WAI-ARIA
 * select-only combobox: a `role="combobox"` button showing the current choice, which opens a
 * `role="listbox"` of `role="option"`s. It renders in place, like every element here (never
 * portalled), so it works inside a module's isolated root and inside a `Dialog`.
 *
 * - Closed: Enter, Space, ArrowDown, or ArrowUp opens it on the current choice; Home and End open it
 *   on the first or last.
 * - Open: the arrows, Home, and End move; typing a letter moves to the next choice starting with it;
 *   Enter or Space chooses and closes; Escape closes without choosing; Tab chooses and moves on.
 * - Pointer and touch: pressing the control toggles it, pressing a choice chooses it, and pressing
 *   anywhere else closes it.
 *
 * Focus stays on the control throughout — the active choice is `aria-activedescendant` — so closing
 * never has to move focus back. Escape stops at the control, so a dialog it sits in stays open. Its
 * size and type follow the shared control (`ek-control`), including the 16px phone size that keeps
 * iOS from zooming (ADR 0065).
 */
export function SelectMenu<Value extends string>(props: SelectMenuProps<Value>): ReactElement {
  const { options, value, onChange } = props;
  const generatedId = useId();
  const triggerId = props.id ?? `${generatedId}-trigger`;
  const listId = `${generatedId}-list`;
  const optionId = (index: number): string => `${generatedId}-option-${index}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const [active, setActive] = useState(selectedIndex);
  const current = options[selectedIndex];

  const close = useCallback(() => setOpen(false), []);
  const openAt = (index: number): void => {
    setActive(Math.min(Math.max(index, 0), options.length - 1));
    setOpen(true);
  };
  const choose = (index: number): void => {
    const option = options[index];
    if (option !== undefined && option.value !== value) {
      onChange(option.value);
    }
    setOpen(false);
  };

  // A press anywhere outside closes it. Listened for on the control's own root — its shadow root
  // inside an isolated module artifact, or the document — never on a global.
  useEffect(() => {
    const element = rootRef.current;
    if (!open || !element) {
      return;
    }
    const root = element.getRootNode() as Document | ShadowRoot;
    const onPointerDown = (event: Event): void => {
      const target = event.composedPath()[0];
      if (!(target instanceof Node) || !element.contains(target)) {
        setOpen(false);
      }
    };
    root.addEventListener("pointerdown", onPointerDown);
    return () => root.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // Opened low in a dialog or on a phone, the list can start below what is in view: whatever scrolls
  // around it shows it, as little as that takes, and a list already in view moves nothing.
  useEffect(() => {
    if (open) {
      listRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [open]);

  // Keeps the active choice visible by scrolling the list itself, never the page.
  useEffect(() => {
    const list = listRef.current;
    const item = list?.children.item(active) as HTMLElement | null | undefined;
    if (!open || !list || !item) {
      return;
    }
    if (item.offsetTop < list.scrollTop) {
      list.scrollTop = item.offsetTop;
    } else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
    }
  }, [active, open]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (props.disabled) {
      return;
    }
    const last = options.length - 1;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        openAt(selectedIndex);
      } else if (event.key === "Home") {
        event.preventDefault();
        openAt(0);
      } else if (event.key === "End") {
        event.preventDefault();
        openAt(last);
      }
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((index) => Math.min(index + 1, last));
        return;
      case "ArrowUp":
        event.preventDefault();
        if (event.altKey) {
          choose(active);
        } else {
          setActive((index) => Math.max(index - 1, 0));
        }
        return;
      case "Home":
        event.preventDefault();
        setActive(0);
        return;
      case "End":
        event.preventDefault();
        setActive(last);
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        choose(active);
        return;
      case "Escape":
        // Closes the list only: a dialog this sits in stays open.
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      case "Tab":
        choose(active);
        return;
      default:
        if (event.key.length === 1 && /\S/u.test(event.key)) {
          const letter = event.key.toLocaleLowerCase();
          const order = [...options.keys()].map((offset) => (active + 1 + offset) % options.length);
          const match = order.find((index) =>
            options[index]?.label.toLocaleLowerCase().startsWith(letter),
          );
          if (match !== undefined) {
            setActive(match);
          }
        }
    }
  };

  const onBlur = (event: FocusEvent<HTMLButtonElement>): void => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !rootRef.current?.contains(next)) {
      close();
    }
  };

  return (
    <div
      className={classNames("ek-select-menu", props.className)}
      data-open={open ? "true" : undefined}
      ref={rootRef}
    >
      <button
        aria-activedescendant={open ? optionId(active) : undefined}
        aria-controls={listId}
        aria-describedby={props["aria-describedby"]}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-invalid={props["aria-invalid"]}
        className="ek-control ek-focusable ek-select-menu__trigger"
        data-testid={props["data-testid"]}
        disabled={props.disabled}
        id={triggerId}
        onBlur={onBlur}
        onClick={(event) => {
          // Safari does not focus a pressed button; the keyboard (and Escape) belong to the control
          // once it is open, so it takes focus itself — without scrolling the page.
          event.currentTarget.focus({ preventScroll: true });
          if (open) {
            close();
          } else {
            openAt(selectedIndex);
          }
        }}
        onKeyDown={onKeyDown}
        role="combobox"
        type="button"
      >
        <span className="ek-select-menu__value">{current?.label ?? ""}</span>
        <span aria-hidden="true" className="ek-select-menu__chevron" />
      </button>
      <div
        aria-labelledby={triggerId}
        className="ek-select-menu__list"
        hidden={!open}
        id={listId}
        ref={listRef}
        role="listbox"
      >
        {options.map((option, index) => (
          // biome-ignore lint/a11y/useFocusableInteractive: in the select-only combobox pattern focus stays on the combobox and the active option is aria-activedescendant, so options are deliberately not focusable.
          // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard is handled on the combobox, which owns focus; this click is the pointer and touch path.
          <div
            aria-selected={option.value === value}
            className="ek-select-menu__option"
            data-active={open && index === active ? "true" : undefined}
            data-value={option.value}
            id={optionId(index)}
            key={option.value}
            // The choice is taken on click; pressing must not move focus off the control first.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(index)}
            onPointerEnter={() => setActive(index)}
            role="option"
          >
            <span className="ek-select-menu__label">{option.label}</span>
            <span aria-hidden="true" className="ek-select-menu__check" />
          </div>
        ))}
      </div>
    </div>
  );
}
