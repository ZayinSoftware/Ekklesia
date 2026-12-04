import {
  type HTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useId,
  useRef,
} from "react";
import { classNames } from "./class-names.js";
import { useFocusTrap } from "./focus-trap.js";

/** Containers: the panel a screen is built from, the dialog that interrupts it, and the tab strip
 * that divides it. */

/**
 * A page's Back action. The caller decides where Back goes: a host that knows its own routes
 * validates any return target before handing it over (ADR 0059); this element only renders it.
 */
export interface PageHeaderBack {
  /** Visible and accessible. Name the destination where it helps: "Back to Signage". */
  readonly label: string;
  /** When Back is a real place, its address: rendered as a link, so it can be opened in a new tab
   * and is announced as a link. Without one, Back is a button. */
  readonly href?: string;
  /** Called on an ordinary activation. A click with a modifier key or the middle button on a link
   * is left to the browser. */
  readonly onBack: () => void;
}

export interface PageHeaderProps {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
  readonly eyebrow?: ReactNode;
  /** The Back action of a nested page (DESIGN.md §4.8): Back plus the page title is the baseline;
   * breadcrumbs are not part of it. */
  readonly back?: PageHeaderBack;
  readonly className?: string;
}

function isBrowserHandledClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  );
}

function BackAction(props: { readonly back: PageHeaderBack }): ReactElement {
  const { back } = props;
  const content = (
    <>
      <span aria-hidden="true" className="ek-page-header__back-symbol">
        ←
      </span>
      {back.label}
    </>
  );
  const className = "ek-button ek-button--quiet ek-button--sm ek-focusable ek-page-header__back";
  if (back.href !== undefined) {
    return (
      <a
        className={className}
        href={back.href}
        onClick={(event) => {
          if (isBrowserHandledClick(event)) {
            return;
          }
          event.preventDefault();
          back.onBack();
        }}
      >
        {content}
      </a>
    );
  }
  return (
    <button className={className} onClick={back.onBack} type="button">
      {content}
    </button>
  );
}

/**
 * The consistent top-level identity and primary-action region for an Ekklesia screen.
 *
 * The title is the page's one `h1`; a section within the page is a `Panel` with its own `h2`. A
 * nested page puts its Back action above the title, and page-level actions sit opposite it.
 */
export function PageHeader(props: PageHeaderProps): ReactElement {
  return (
    <header className={classNames("ek-page-header", props.className)}>
      <div className="ek-page-header__copy">
        {props.back === undefined ? undefined : <BackAction back={props.back} />}
        {props.eyebrow === undefined ? undefined : (
          <span className="ek-page-header__eyebrow">{props.eyebrow}</span>
        )}
        <h1 className="ek-page-header__title">{props.title}</h1>
        {props.description === undefined ? undefined : (
          <p className="ek-page-header__description">{props.description}</p>
        )}
      </div>
      {props.actions === undefined ? undefined : (
        <div className="ek-page-header__actions">{props.actions}</div>
      )}
    </header>
  );
}

export interface ActionBarProps extends HTMLAttributes<HTMLDivElement> {
  readonly children?: ReactNode;
  readonly label?: string;
}

/** A wrapping row of related controls with predictable spacing and alignment. */
export function ActionBar(props: ActionBarProps): ReactElement {
  const { children, className, label, ...rest } = props;
  return (
    <div
      {...rest}
      {...(label === undefined ? {} : { "aria-label": label })}
      className={classNames("ek-action-bar", className)}
    >
      {children}
    </div>
  );
}

export interface PanelProps {
  readonly title?: ReactNode;
  readonly description?: ReactNode;
  /** Controls rendered opposite the title — a primary action, a filter, a status badge. */
  readonly actions?: ReactNode;
  readonly raised?: boolean;
  readonly className?: string;
  readonly children?: ReactNode;
}

export function Panel(props: PanelProps): ReactElement {
  const hasHeader = props.title !== undefined || props.actions !== undefined;
  return (
    <section
      className={classNames(
        "ek-panel",
        props.raised === true && "ek-panel--raised",
        props.className,
      )}
    >
      {hasHeader ? (
        <header className="ek-panel__header">
          <div className="ek-panel__heading">
            {props.title === undefined ? undefined : (
              <h2 className="ek-panel__title">{props.title}</h2>
            )}
            {props.description === undefined ? undefined : (
              <p className="ek-panel__description">{props.description}</p>
            )}
          </div>
          {props.actions}
        </header>
      ) : undefined}
      {props.children}
    </section>
  );
}

export interface DialogProps {
  readonly open: boolean;
  /** The dialog's accessible name, rendered as its heading. */
  readonly title: ReactNode;
  /** A short statement of what the dialog is about, announced with its name (`aria-describedby`). */
  readonly description?: ReactNode;
  readonly onDismiss: () => void;
  /**
   * Whether Escape dismisses the dialog. Default `true`. A caller turns it off while something is
   * in progress that dismissing would leave half-done.
   */
  readonly dismissible?: boolean;
  /** Where focus starts. Without one, the dialog itself, so its name and description are read. */
  readonly initialFocusRef?: RefObject<HTMLElement | null>;
  /** Buttons for the dialog's decisions, rendered in a trailing-aligned row. */
  readonly actions?: ReactNode;
  readonly className?: string;
  readonly children?: ReactNode;
  readonly "data-testid"?: string;
}

/**
 * A modal dialog rendered in place rather than portalled to `document.body`.
 *
 * Portalling is what a document-scoped component library does. It is exactly wrong here: a module
 * artifact's dialog portalled to the host document would escape the artifact's isolated root, lose
 * its styles, and render over the Dashboard — which is the leak this package exists to prevent. The
 * scrim is `position: fixed`, so it still covers the viewport from wherever it is rendered, and it
 * takes every pointer event, so nothing behind the dialog can be clicked.
 *
 * While open, keyboard focus is trapped inside it ({@link useFocusTrap}): Tab and Shift+Tab wrap,
 * and focus returns to the control that opened it when it closes. Escape dismisses it unless the
 * caller says that is not safe right now. Escape is handled on the dialog itself and goes no
 * further, so a drawer or menu the dialog was opened from does not close with it. Assistive
 * technology is told it is modal (`aria-modal`), named by its title, and described by its
 * description.
 */
export function Dialog(props: DialogProps): ReactElement | null {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const { onDismiss, open } = props;
  const dismissible = props.dismissible ?? true;
  const trapKeyDown = useFocusTrap(dialogRef, open, {
    ...(props.initialFocusRef ? { initialFocus: props.initialFocusRef } : {}),
  });

  if (!open) {
    return null;
  }

  return (
    <div
      className="ek-dialog__scrim"
      // The scrim is the barrier between the dialog and the page: a press on it reaches nothing
      // behind it and does not dismiss the dialog, which only ever closes deliberately.
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
        }
      }}
    >
      <div
        aria-describedby={props.description === undefined ? undefined : descriptionId}
        aria-labelledby={titleId}
        aria-modal="true"
        className={classNames("ek-dialog", "ek-focusable", props.className)}
        data-testid={props["data-testid"]}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (dismissible) {
              onDismiss();
            }
            return;
          }
          trapKeyDown(event);
        }}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        <h2 className="ek-dialog__title" id={titleId}>
          {props.title}
        </h2>
        {props.description === undefined ? undefined : (
          <div className="ek-dialog__description" id={descriptionId}>
            {props.description}
          </div>
        )}
        {props.children}
        {props.actions === undefined ? undefined : (
          <div className="ek-dialog__actions">{props.actions}</div>
        )}
      </div>
    </div>
  );
}

export interface TabDefinition {
  readonly id: string;
  readonly label: ReactNode;
  readonly content: ReactNode;
}

export interface TabsProps {
  readonly tabs: readonly TabDefinition[];
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
  /** Names the tab strip for assistive technology. */
  readonly label: string;
  readonly className?: string;
}

/**
 * A controlled tab strip with the WAI-ARIA keyboard behaviour: arrow keys move between tabs, `Home`
 * and `End` jump to the ends, and only the selected tab is in the tab order.
 *
 * The panel itself carries `tabIndex={0}`, which the linter's generic "non-interactive elements do
 * not take a tab stop" rule objects to. The WAI-ARIA Authoring Practices require it: without it a
 * keyboard user cannot reach or scroll panel content that contains no focusable element of its own.
 * Removing it would be an accessibility regression, not a fix, so the rule is suppressed at that one
 * attribute rather than the behaviour being changed.
 */
export function Tabs(props: TabsProps): ReactElement {
  const baseId = useId();
  const selected = props.tabs.find((tab) => tab.id === props.selectedId) ?? props.tabs[0];

  /** Selects a tab from the keyboard, and moves focus to it with the selection, as the WAI-ARIA tabs
   * pattern requires: focus never stays on a tab that has just left the tab order. The tab is found
   * among its siblings, not by a document lookup, so this works inside a module's shadow root too
   * (ADR 0040). */
  function selectFromKeyboard(target: HTMLElement, id: string): void {
    props.onSelect(id);
    const tabId = `${baseId}-${id}-tab`;
    const next = [...(target.parentElement?.children ?? [])].find((tab) => tab.id === tabId);
    (next as HTMLElement | undefined)?.focus();
  }

  function move(target: HTMLElement, offset: number): void {
    const index = props.tabs.findIndex((tab) => tab.id === selected?.id);
    if (index < 0 || props.tabs.length === 0) {
      return;
    }
    const next = props.tabs[(index + offset + props.tabs.length) % props.tabs.length];
    if (next) {
      selectFromKeyboard(target, next.id);
    }
  }

  return (
    <div className={classNames(props.className)}>
      <div aria-label={props.label} className="ek-tabs__list" role="tablist">
        {props.tabs.map((tab) => {
          const isSelected = tab.id === selected?.id;
          return (
            <button
              aria-controls={`${baseId}-${tab.id}-panel`}
              aria-selected={isSelected}
              className="ek-tab ek-focusable"
              id={`${baseId}-${tab.id}-tab`}
              key={tab.id}
              onClick={() => props.onSelect(tab.id)}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  move(event.currentTarget, 1);
                } else if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  move(event.currentTarget, -1);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  const first = props.tabs[0];
                  if (first) {
                    selectFromKeyboard(event.currentTarget, first.id);
                  }
                } else if (event.key === "End") {
                  event.preventDefault();
                  const last = props.tabs[props.tabs.length - 1];
                  if (last) {
                    selectFromKeyboard(event.currentTarget, last.id);
                  }
                }
              }}
              role="tab"
              tabIndex={isSelected ? 0 : -1}
              type="button"
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {selected === undefined ? undefined : (
        <div
          aria-labelledby={`${baseId}-${selected.id}-tab`}
          className="ek-tabs__panel"
          id={`${baseId}-${selected.id}-panel`}
          role="tabpanel"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a tab panel is required to be focusable (see above).
          tabIndex={0}
        >
          {selected.content}
        </div>
      )}
    </div>
  );
}
