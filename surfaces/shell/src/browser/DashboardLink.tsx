import type {
  CSSProperties,
  FocusEventHandler,
  KeyboardEventHandler,
  MouseEventHandler,
  ReactElement,
  ReactNode,
  Ref,
} from "react";
import {
  type DashboardDestination,
  dashboardPath,
  dashboardPathReturningTo,
} from "../dashboard-routes.js";
import type { HostHistory } from "./host-history.js";

export interface DashboardLinkProps {
  readonly history: HostHistory;
  readonly to: DashboardDestination;
  /** Carries this page as the place to come back to (`?return=`, ADR 0063). */
  readonly returnTo?: DashboardDestination;
  /** A non-personal query for the destination, such as Accounts' status filter, built by a route
   * helper from typed values (`accountStatusSearch`), never from typed text. Not with `returnTo`. */
  readonly search?: string;
  readonly children: ReactNode;
  /** Marks the link as the page currently open, for assistive technology and visually. */
  readonly current?: boolean;
  /** `navigation` for the sidebar and lists, `action` for a button-like link, `text` for a link in
   * running text or a card, styled by its own `className`. */
  readonly variant?: "navigation" | "action" | "text";
  /** Called after an in-place navigation, including to the page already open — for a drawer that
   * closes once a destination is chosen. Not called for a click the browser handles itself. */
  readonly onNavigate?: () => void;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly onBlur?: FocusEventHandler<HTMLAnchorElement>;
  readonly onFocus?: FocusEventHandler<HTMLAnchorElement>;
  readonly onKeyDown?: KeyboardEventHandler<HTMLAnchorElement>;
  readonly onMouseEnter?: MouseEventHandler<HTMLAnchorElement>;
  readonly onMouseLeave?: MouseEventHandler<HTMLAnchorElement>;
  readonly "data-testid"?: string;
  /** Presentation hooks for the shell stylesheet, such as `data-nav-ancestor`. */
  readonly dataAttributes?: Readonly<Record<`data-${string}`, string | undefined>>;
  /** For a link that is an item of a menu (the account menu): its role, its roving `tabIndex`, and
   * a ref so the menu can move focus to it. */
  readonly role?: "menuitem";
  readonly tabIndex?: number;
  readonly ref?: Ref<HTMLAnchorElement>;
}

/**
 * A navigation link's layout and its open-page look are the shell stylesheet's `ek-shell-link`
 * (ADR 0058), never inline styles: an inline `justify-content` once outranked the collapsed sidebar's
 * centring and pushed every icon to one side (ADR 0064). The open page is shown by weight as well as
 * colour, so it never depends on colour alone.
 */
const variantClass = {
  action: "ek-button ek-focusable ek-button--secondary",
  navigation: "ek-button ek-focusable ek-button--quiet ek-shell-link",
  text: "ek-focusable",
} as const;

const actionStyle: CSSProperties = { textDecoration: "none" };

/** A click the browser should handle itself: a new tab or window, a download, or another button. */
export function isBrowserHandledClick(event: {
  readonly defaultPrevented: boolean;
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}): boolean {
  return (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  );
}

/**
 * A link to a Dashboard page, as a real `<a href>` (ADR 0057).
 *
 * A real link rather than a button, because it is one: it can be opened in a new tab, copied, and
 * bookmarked, and assistive technology announces it as a link. An ordinary click opens the page in
 * place through the shell's history instead of reloading the document; every other click — with a
 * modifier key, or the middle button — is left to the browser.
 */
export function DashboardLink(props: DashboardLinkProps): ReactElement {
  const href = props.returnTo
    ? dashboardPathReturningTo(props.to, props.returnTo)
    : `${dashboardPath(props.to)}${props.search ?? ""}`;
  const variant = props.variant ?? "navigation";
  const baseStyle = variant === "navigation" ? undefined : actionStyle;
  return (
    <a
      aria-current={props.current ? "page" : undefined}
      className={
        props.className ? `${variantClass[variant]} ${props.className}` : variantClass[variant]
      }
      data-testid={props["data-testid"]}
      href={href}
      onBlur={props.onBlur}
      onClick={(event) => {
        if (isBrowserHandledClick(event)) {
          return;
        }
        event.preventDefault();
        props.history.push(href);
        props.onNavigate?.();
      }}
      onFocus={props.onFocus}
      onKeyDown={props.onKeyDown}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      ref={props.ref}
      role={props.role}
      style={props.style ? { ...baseStyle, ...props.style } : baseStyle}
      {...(props.dataAttributes ?? {})}
      tabIndex={props.tabIndex}
    >
      {props.children}
    </a>
  );
}
