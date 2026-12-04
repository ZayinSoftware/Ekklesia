import {
  type KeyboardEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { DashboardDestination } from "../dashboard-routes.js";
import type { HostAccount } from "../host-protocol.js";
import { AccountAvatar, accountDisplayName } from "./AccountAvatar.js";
import { DashboardLink } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";
import { useNavTooltip } from "./NavTooltip.js";
import { controlHeight, type NavigationPresentation } from "./ShellNavigation.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";

export interface AccountMenuProps {
  readonly presentation: NavigationPresentation;
  readonly history: HostHistory;
  /** Who is signed in, or `"unavailable"` when their account could not be loaded: the control then
   * names the area rather than the person, and still offers every destination. */
  readonly account: HostAccount | "unavailable";
  readonly onSignOut: () => void;
  /** Called after choosing a destination, so a drawer around the menu can close. */
  readonly onNavigate?: () => void;
}

type AccountAction =
  | {
      readonly kind: "link";
      readonly id: string;
      readonly label: string;
      readonly icon: ShellIconName;
      readonly testId: string;
      readonly to: DashboardDestination;
    }
  | {
      readonly kind: "button";
      readonly id: string;
      readonly label: string;
      readonly icon: ShellIconName;
      readonly testId: string;
      readonly run: () => void;
    };

/**
 * The signed-in person's account control, at the bottom of the navigation (DESIGN.md §4.5).
 *
 * A product-owned menu button — never browser UI — following the WAI-ARIA menu button pattern: the
 * trigger says it opens a menu and whether it is open; opening moves focus to the first item (or
 * the last, from ArrowUp); arrow keys, Home, and End move between items; Escape closes it and
 * returns focus to the trigger; Tab or a pointer press outside closes it and leaves focus where it
 * went.
 *
 * It shows **who is signed in** — their name and email beside their initials (ADR 0062) — and
 * offers only destinations that work: Account (`/account`), Appearance (`/account/appearance`), Your
 * access (`/account/access`, ADR 0097 design §3.13), and Sign out. Account and Appearance are real links, so they open in a new tab like any other. When
 * the account cannot be loaded, the control names the area ("Your account") rather than the person.
 */
export function AccountMenu(props: AccountMenuProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [initialFocus, setInitialFocus] = useState<"first" | "last">("first");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  const menuId = useId();
  const triggerId = useId();
  const { collapsed } = props.presentation;
  const account = props.account === "unavailable" ? undefined : props.account;
  const name = account ? accountDisplayName(account) : "Your account";
  const { tooltip, triggerProps } = useNavTooltip(name, collapsed && !open);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const actions: readonly AccountAction[] = [
    {
      icon: "account",
      id: "account",
      kind: "link",
      label: "Account",
      testId: "host-account-link",
      to: { kind: "account" },
    },
    {
      icon: "appearance",
      id: "appearance",
      kind: "link",
      label: "Appearance",
      testId: "host-appearance-link",
      to: { kind: "account-section", section: "appearance" },
    },
    {
      icon: "yourAccess",
      id: "your-access",
      kind: "link",
      label: "Your access",
      testId: "host-your-access-link",
      to: { kind: "account-section", section: "access" },
    },
    {
      icon: "signOut",
      id: "sign-out",
      kind: "button",
      label: "Sign out",
      run: () => {
        setOpen(false);
        props.onSignOut();
      },
      testId: "host-logout",
    },
  ];

  const openMenu = (focus: "first" | "last"): void => {
    setInitialFocus(focus);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const items = itemRefs.current.filter((item): item is HTMLElement => item !== null);
    (initialFocus === "last" ? items.at(-1) : items[0])?.focus();
  }, [initialFocus, open]);

  // A press anywhere outside the menu and its trigger dismisses it, leaving focus alone.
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
    const items = itemRefs.current.filter((item): item is HTMLElement => item !== null);
    const index = items.indexOf(event.target as HTMLElement);
    const focusAt = (next: number): void => {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };
    if (event.key === "Escape") {
      // Only the menu closes: a drawer around it stays open.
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
    <div ref={wrapperRef}>
      {open ? (
        <div className="ek-shell-menu" data-testid="host-account-menu-popover">
          {account ? (
            <div className="ek-shell-menu__identity" data-testid="host-account-identity">
              <span className="ek-shell-menu__identity-name">{accountDisplayName(account)}</span>
              {account.name.trim().length > 0 ? (
                <span className="ek-shell-menu__identity-email">{account.email}</span>
              ) : undefined}
            </div>
          ) : undefined}
          <div
            aria-labelledby={triggerId}
            className="ek-shell-menu__items"
            data-testid="host-account-menu-list"
            id={menuId}
            onKeyDown={onMenuKeyDown}
            role="menu"
          >
            {actions.map((action, index) => {
              const ref = (element: HTMLElement | null): void => {
                itemRefs.current[index] = element;
              };
              const content = (
                <>
                  <ShellIcon name={action.icon} />
                  {action.label}
                </>
              );
              return action.kind === "link" ? (
                <DashboardLink
                  className="ek-shell-menu__item"
                  data-testid={action.testId}
                  history={props.history}
                  key={action.id}
                  onNavigate={() => {
                    setOpen(false);
                    props.onNavigate?.();
                  }}
                  ref={ref}
                  role="menuitem"
                  style={{ minHeight: controlHeight(props.presentation) }}
                  tabIndex={-1}
                  to={action.to}
                >
                  {content}
                </DashboardLink>
              ) : (
                <button
                  className="ek-button ek-focusable ek-button--quiet ek-shell-menu__item"
                  data-testid={action.testId}
                  key={action.id}
                  onClick={action.run}
                  ref={ref}
                  role="menuitem"
                  style={{ minHeight: controlHeight(props.presentation) }}
                  tabIndex={-1}
                  type="button"
                >
                  {content}
                </button>
              );
            })}
          </div>
        </div>
      ) : undefined}
      <button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        className="ek-button ek-focusable ek-button--quiet ek-shell-nav-item"
        data-testid="host-account-menu"
        id={triggerId}
        onClick={() => (open ? close(false) : openMenu("first"))}
        ref={triggerRef}
        style={{ minHeight: controlHeight(props.presentation), width: "100%" }}
        type="button"
        {...triggerProps}
        onKeyDown={(event) => {
          triggerProps.onKeyDown(event);
          if (event.key === "ArrowDown") {
            event.preventDefault();
            openMenu("first");
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            openMenu("last");
          }
        }}
      >
        {account ? <AccountAvatar account={account} /> : <ShellIcon name="account" />}
        <span className={collapsed ? "ek-shell-visually-hidden" : "ek-shell-account-trigger__copy"}>
          <span className="ek-shell-nav-item__label">{name}</span>
          {account && !collapsed && account.name.trim().length > 0 ? (
            <span className="ek-shell-nav-item__label ek-shell-account-trigger__email">
              {account.email}
            </span>
          ) : undefined}
        </span>
      </button>
      {tooltip}
    </div>
  );
}
