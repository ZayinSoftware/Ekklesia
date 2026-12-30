import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type DashboardRoute, dashboardRouteKey } from "../dashboard-routes.js";
import type { DashboardNavigation, DashboardSettings, HostAccount } from "../host-protocol.js";
import type { InstallationPresentation } from "../installation-protocol.js";
import { AccountMenu } from "./AccountMenu.js";
import type { HostHistory } from "./host-history.js";
import type { HostViewport } from "./host-viewport.js";
import { useNavTooltip } from "./NavTooltip.js";
import type { NavigationExpansionPreference } from "./navigation-expansion.js";
import {
  controlHeight,
  focusedModule,
  type NavigationContext,
  type NavigationExpansion,
  NavigationList,
  type NavigationPresentation,
  ShellBrand,
} from "./ShellNavigation.js";
import { lockDocumentScroll } from "./scroll-lock.js";
import { ShellIcon } from "./shell-icons.js";
import { SHELL_STYLESHEET } from "./shell-styles.js";
import type { SidebarMode, SidebarPreference } from "./sidebar-preference.js";

const SIDEBAR_NAV_ID = "ekklesia-sidebar-navigation";
const DRAWER_ID = "ekklesia-navigation-drawer";
const DRAWER_NAV_ID = "ekklesia-drawer-navigation";
const SIDEBAR_WIDTH: Record<SidebarMode, string> = { collapsed: "4.5rem", expanded: "16rem" };

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ShellLayoutProps {
  readonly history: HostHistory;
  readonly navigation: DashboardNavigation;
  readonly settings: DashboardSettings | "unavailable";
  readonly account: HostAccount | "unavailable";
  /** The church's name, logo, and sidebar choice (ADR 0102 §9), for the identity card. */
  readonly presentation: InstallationPresentation;
  readonly route: DashboardRoute;
  readonly viewport: HostViewport;
  readonly sidebarPreference: SidebarPreference;
  /** Which navigation groups this browser keeps folded shut (ADR 0067). */
  readonly navigationExpansion: NavigationExpansionPreference;
  readonly mainRef: RefObject<HTMLElement | null>;
  readonly pageTitle: string | undefined;
  /** The validated `?return=` of the open page (ADR 0063): ties a module's Settings page to the module
   * it was opened from, so that module's own navigation stays (ADR 0068). */
  readonly returnTarget?: string | undefined;
  readonly onSignOut: () => void;
  /** The page. A function is given whether the open module's own navigation is showing (ADR 0068). */
  readonly children: ReactNode | ((state: { readonly moduleNavigation: boolean }) => ReactNode);
}

function SidebarToggle(props: {
  readonly mode: SidebarMode;
  readonly onToggle: () => void;
}): ReactElement {
  const label = props.mode === "expanded" ? "Collapse navigation" : "Expand navigation";
  const { tooltip, triggerProps } = useNavTooltip(label, props.mode === "collapsed");
  return (
    <>
      <button
        aria-controls={SIDEBAR_NAV_ID}
        aria-expanded={props.mode === "expanded"}
        aria-label={label}
        className="ek-button ek-focusable ek-button--quiet ek-icon-button ek-shell-sidebar__control"
        data-testid="sidebar-toggle"
        onClick={props.onToggle}
        style={{ minHeight: controlHeight({ collapsed: false, compact: false }) }}
        type="button"
        {...triggerProps}
      >
        <ShellIcon name={props.mode === "expanded" ? "collapseSidebar" : "expandSidebar"} />
      </button>
      {tooltip}
    </>
  );
}

/**
 * The desktop and tablet sidebar (DESIGN.md §4.2): identity at the top, the navigation, and the
 * account area anchored at the bottom. Collapsed, it is icons only, each named by a tooltip.
 *
 * With the church's branding hidden (DESIGN.md: Hidden "removes the whole branding card and the
 * space it takes"), there is no identity row at all: the navigation starts at the top, and the
 * button that collapses and expands the sidebar moves to just above the account area, in both
 * states, so it never takes the identity's place or jumps between ends.
 *
 * Collapsing and expanding change its width at once, with no slide: while the width moved, the
 * identity was laid out again at every step (the name rewrapping, the logo squeezed), which read as
 * the card redrawing itself.
 *
 * It is navigation and nothing else (ADR 0064): pairing a display is Settings → Displays.
 */
function Sidebar(props: {
  readonly history: HostHistory;
  readonly navigation: DashboardNavigation;
  readonly settings: DashboardSettings | "unavailable";
  readonly account: HostAccount | "unavailable";
  readonly presentation: InstallationPresentation;
  readonly route: DashboardRoute;
  readonly mode: SidebarMode;
  readonly expansion: NavigationExpansion;
  readonly context: NavigationContext;
  readonly returnTarget?: string | undefined;
  readonly onToggle: () => void;
  readonly onSignOut: () => void;
}): ReactElement {
  const presentation: NavigationPresentation = {
    collapsed: props.mode === "collapsed",
    compact: false,
  };
  const hidden = props.presentation.sidebar === "hidden";
  const toggle = <SidebarToggle mode={props.mode} onToggle={props.onToggle} />;
  return (
    <aside
      className="ek-shell-sidebar"
      data-branding={hidden ? "hidden" : undefined}
      data-sidebar={props.mode}
      data-testid="host-sidebar"
      style={{ width: SIDEBAR_WIDTH[props.mode] }}
    >
      {hidden ? undefined : (
        <div className="ek-shell-sidebar__top" data-testid="sidebar-top">
          <ShellBrand collapsed={props.mode === "collapsed"} presentation={props.presentation} />
          {toggle}
        </div>
      )}
      <div className="ek-shell-sidebar__scroll">
        <NavigationList
          context={props.context}
          returnTarget={props.returnTarget}
          expansion={props.expansion}
          history={props.history}
          id={SIDEBAR_NAV_ID}
          navigation={props.navigation}
          presentation={presentation}
          route={props.route}
          settings={props.settings}
        />
      </div>
      {hidden ? (
        <div className="ek-shell-sidebar__toggle-row" data-testid="sidebar-toggle-row">
          {toggle}
        </div>
      ) : undefined}
      <div className="ek-shell-sidebar__bottom">
        <AccountMenu
          account={props.account}
          history={props.history}
          onSignOut={props.onSignOut}
          presentation={presentation}
        />
      </div>
    </aside>
  );
}

/**
 * The phone navigation (DESIGN.md §4.6): the same hierarchy, current page, and account area as the
 * sidebar, in a modal drawer.
 *
 * It is a real modal: `role="dialog"` with `aria-modal`, the page behind it `inert`, and Tab and
 * Shift+Tab kept inside it here as well, for a browser that does not yet honour `inert`. Opening
 * moves focus to its close button; Escape, the close button, and the backdrop dismiss it and the
 * layout returns focus to the trigger.
 */
function NavigationDrawer(props: {
  readonly history: HostHistory;
  readonly navigation: DashboardNavigation;
  readonly settings: DashboardSettings | "unavailable";
  readonly account: HostAccount | "unavailable";
  readonly presentation: InstallationPresentation;
  readonly route: DashboardRoute;
  readonly expansion: NavigationExpansion;
  readonly context: NavigationContext;
  readonly returnTarget?: string | undefined;
  readonly scrollRegionRef: RefObject<HTMLDivElement | null>;
  readonly onDismiss: () => void;
  readonly onNavigate: () => void;
  readonly onSignOut: () => void;
}): ReactElement {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const presentation: NavigationPresentation = { collapsed: false, compact: true };

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      props.onDismiss();
      return;
    }
    if (event.key !== "Tab" || !panelRef.current) {
      return;
    }
    const focusable = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable.at(-1);
    const active = panelRef.current.ownerDocument.activeElement;
    if (event.shiftKey && (active === first || !panelRef.current.contains(active))) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && (active === last || !panelRef.current.contains(active))) {
      event.preventDefault();
      first?.focus();
    }
  };

  return (
    <>
      <div
        aria-hidden="true"
        className="ek-shell-drawer-backdrop"
        data-testid="navigation-drawer-backdrop"
        onClick={props.onDismiss}
      />
      <div
        aria-label="Navigation"
        aria-modal="true"
        className="ek-shell-drawer"
        data-testid="navigation-drawer"
        id={DRAWER_ID}
        onKeyDown={onKeyDown}
        ref={panelRef}
        role="dialog"
      >
        <div className="ek-shell-sidebar__top">
          <ShellBrand collapsed={false} presentation={props.presentation} />
          <button
            aria-label="Close navigation"
            className="ek-button ek-focusable ek-button--quiet ek-icon-button ek-shell-sidebar__control"
            data-testid="navigation-drawer-close"
            onClick={props.onDismiss}
            ref={closeRef}
            style={{
              minHeight: controlHeight(presentation),
              minWidth: controlHeight(presentation),
            }}
            type="button"
          >
            <ShellIcon name="closeNavigation" />
          </button>
        </div>
        <div
          className="ek-shell-sidebar__scroll"
          data-testid="navigation-drawer-scroll"
          ref={props.scrollRegionRef}
        >
          <NavigationList
            context={props.context}
            returnTarget={props.returnTarget}
            expansion={props.expansion}
            history={props.history}
            id={DRAWER_NAV_ID}
            navigation={props.navigation}
            onNavigate={props.onNavigate}
            presentation={presentation}
            route={props.route}
            settings={props.settings}
          />
        </div>
        <div className="ek-shell-sidebar__bottom">
          <AccountMenu
            account={props.account}
            history={props.history}
            onNavigate={props.onNavigate}
            onSignOut={props.onSignOut}
            presentation={presentation}
          />
        </div>
      </div>
    </>
  );
}

/** Which page is showing, by its canonical address, so moving between two Settings sections or two
 * modules is a page change and a respelling of the same page is not. */
function routeKey(route: DashboardRoute): string {
  return dashboardRouteKey(route);
}

/**
 * The authenticated Dashboard's frame (ADR 0058): a collapsible sidebar on wide screens, a drawer
 * on phones, and the page.
 *
 * The page's `<main>` keeps one position in the tree whichever layout is showing, so changing
 * layout — rotating a tablet, resizing a window — never remounts the open module. The route comes
 * from the URL (ADR 0057) and the desktop mode from the sidebar preference, so neither is touched by
 * a layout change; only an open drawer is dropped, and focus that was inside it lands on the page.
 * There is no application top bar on a wide screen. On a phone a restrained header stays at the top
 * while the page scrolls — the menu trigger and the open page's name, below the status bar or notch
 * — so the navigation is always one tap away (ADR 0064).
 */
export function ShellLayout(props: ShellLayoutProps): ReactElement {
  const { viewport, sidebarPreference, navigationExpansion, mainRef, route, navigation } = props;
  const subscribe = useCallback((listener: () => void) => viewport.subscribe(listener), [viewport]);
  const readCompact = useCallback(() => viewport.isCompact(), [viewport]);
  const compact = useSyncExternalStore(subscribe, readCompact, readCompact);
  const [mode, setMode] = useState<SidebarMode>(() => sidebarPreference.read() ?? "expanded");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const pendingFocus = useRef<"trigger" | "main" | undefined>(undefined);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const drawerScrollRef = useRef<HTMLDivElement>(null);
  const previousCompact = useRef(compact);
  const previousRoute = useRef(routeKey(route));
  const currentRoute = useRef(routeKey(route));
  currentRoute.current = routeKey(route);

  const toggleMode = (): void => {
    const next: SidebarMode = mode === "expanded" ? "collapsed" : "expanded";
    setMode(next);
    sidebarPreference.write(next);
  };

  // Which groups are folded shut here (ADR 0067): this browser's choice, shared by the sidebar and
  // the drawer, and never sent anywhere.
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() =>
    navigationExpansion.readCollapsed(),
  );
  const toggleGroup = useCallback(
    (groupId: string) => {
      setCollapsedGroups((current) => {
        const next = new Set(current);
        if (!next.delete(groupId)) {
          next.add(groupId);
        }
        navigationExpansion.writeCollapsed(next);
        return next;
      });
    },
    [navigationExpansion],
  );
  const expansion: NavigationExpansion = { collapsed: collapsedGroups, toggle: toggleGroup };

  // Inside a module the sidebar shows that module's own navigation (ADR 0068). "All modules" shows the
  // global list again without leaving the page: the address the person released it at is remembered,
  // so it holds only while that page stays open, and Back to it later starts focused again.
  const [releasedAt, setReleasedAt] = useState<string | undefined>(undefined);
  const navigationContext: NavigationContext = {
    release: () => setReleasedAt(currentRoute.current),
    released: releasedAt !== undefined && releasedAt === routeKey(route),
    resume: () => setReleasedAt(undefined),
  };

  // Arriving at a module — a deep link, a refresh, Back, or any link — opens the group it is in, so
  // the open page is never hidden inside a folded group with nothing to say where it is. Only on
  // arrival: folding that group again afterwards is the person's choice, and the group then shows
  // that the open page is inside it.
  const openModuleId = route.kind === "module" ? route.moduleId : undefined;
  const revealedModuleId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (openModuleId === revealedModuleId.current) {
      return;
    }
    revealedModuleId.current = openModuleId;
    const group = navigation.groups.find((candidate) =>
      candidate.modules.some((entry) => entry.descriptor.id === openModuleId),
    );
    if (group === undefined) {
      return;
    }
    setCollapsedGroups((current) => {
      if (!current.has(group.id)) {
        return current;
      }
      const next = new Set(current);
      next.delete(group.id);
      navigationExpansion.writeCollapsed(next);
      return next;
    });
  }, [navigation, navigationExpansion, openModuleId]);

  const closeDrawer = useCallback((focus: "trigger" | "main") => {
    pendingFocus.current = focus;
    setDrawerOpen(false);
  }, []);

  // A layout change drops an open drawer. Focus inside a drawer or sidebar that just went away
  // would otherwise fall to the document; it lands on the page instead.
  useLayoutEffect(() => {
    if (previousCompact.current === compact) {
      return;
    }
    previousCompact.current = compact;
    if (drawerOpen) {
      closeDrawer("main");
      return;
    }
    const owner = mainRef.current?.ownerDocument;
    if (owner && (owner.activeElement === null || owner.activeElement === owner.body)) {
      mainRef.current?.focus();
    }
  }, [closeDrawer, compact, drawerOpen, mainRef]);

  // Back and Forward close the drawer too; the shell moves focus to the new page itself.
  useEffect(() => {
    const key = routeKey(route);
    if (previousRoute.current !== key) {
      previousRoute.current = key;
      setDrawerOpen(false);
      setReleasedAt(undefined);
    }
  }, [route]);

  useEffect(() => {
    if (drawerOpen || pendingFocus.current === undefined) {
      return;
    }
    const target = pendingFocus.current === "trigger" ? triggerRef.current : mainRef.current;
    pendingFocus.current = undefined;
    // Never scrolls: the trigger sits in the phone's sticky header, which is always in view, and
    // the browser would otherwise scroll the page to clear the header's scroll padding.
    target?.focus({ preventScroll: true });
  }, [drawerOpen, mainRef]);

  const moduleNavigation =
    !navigationContext.released &&
    focusedModule(navigation, route, props.returnTarget) !== undefined;
  const showDrawer = compact && drawerOpen;
  const pageInert = showDrawer ? true : undefined;

  // While the drawer is open the page behind it does not scroll — not by touch, not by
  // pull-to-refresh, not by keyboard — and only the drawer's own list does (ADR 0065). Closing it
  // puts the page back exactly where it was, unless a different page opened meanwhile (chosen in the
  // drawer, or by Back and Forward), which starts at its own top instead.
  useLayoutEffect(() => {
    const owner = mainRef.current?.ownerDocument;
    if (!showDrawer || !owner) {
      return;
    }
    const lockedRoute = currentRoute.current;
    const release = lockDocumentScroll(owner, drawerScrollRef.current);
    return () => release({ restoreScroll: currentRoute.current === lockedRoute });
  }, [mainRef, showDrawer]);

  return (
    <div
      className="ek-shell-root"
      data-layout={compact ? "compact" : "wide"}
      data-testid="host-shell"
      style={{
        display: compact ? "block" : "grid",
        gridTemplateColumns: compact ? undefined : "auto minmax(0, 1fr)",
        minWidth: 0,
        width: "100%",
      }}
    >
      <style>{SHELL_STYLESHEET}</style>
      {compact ? undefined : (
        <Sidebar
          account={props.account}
          presentation={props.presentation}
          context={navigationContext}
          expansion={expansion}
          history={props.history}
          mode={mode}
          returnTarget={props.returnTarget}
          navigation={props.navigation}
          onSignOut={props.onSignOut}
          onToggle={toggleMode}
          route={route}
          settings={props.settings}
        />
      )}
      <div style={{ minWidth: 0 }}>
        {compact ? (
          <header className="ek-shell-mobile-bar" data-testid="mobile-header" inert={pageInert}>
            <button
              aria-controls={DRAWER_ID}
              aria-expanded={showDrawer}
              aria-label="Open navigation"
              className="ek-button ek-focusable ek-button--quiet ek-icon-button"
              data-testid="mobile-navigation-trigger"
              onClick={() => setDrawerOpen(true)}
              ref={triggerRef}
              style={{
                minHeight: controlHeight({ collapsed: false, compact: true }),
                minWidth: controlHeight({ collapsed: false, compact: true }),
              }}
              type="button"
            >
              <ShellIcon name="openNavigation" size={24} />
            </button>
            {/* The page's own <h1> names it for assistive technology; this is its visual echo
                while that heading is scrolled away, so it is not announced twice. */}
            {props.pageTitle === undefined ? undefined : (
              <span
                aria-hidden="true"
                className="ek-shell-mobile-bar__title"
                data-testid="mobile-header-title"
              >
                {props.pageTitle}
              </span>
            )}
          </header>
        ) : undefined}
        <main
          aria-label={props.pageTitle}
          className="ek-shell-main"
          data-testid="host-main-region"
          inert={pageInert}
          ref={mainRef}
          style={{
            boxSizing: "border-box",
            minWidth: 0,
            // A programmatic focus target after a page change (never in the tab order).
            outline: "none",
            // Content that is too wide never widens the page. Not `auto`: that would make this the
            // scrolling box for everything in it, and `position: sticky` in a module would hold to
            // a box that never moves.
            overflowX: "clip",
          }}
          tabIndex={-1}
        >
          {typeof props.children === "function"
            ? props.children({ moduleNavigation })
            : props.children}
        </main>
      </div>
      {showDrawer ? (
        <NavigationDrawer
          account={props.account}
          presentation={props.presentation}
          context={navigationContext}
          expansion={expansion}
          history={props.history}
          navigation={props.navigation}
          returnTarget={props.returnTarget}
          onDismiss={() => closeDrawer("trigger")}
          onNavigate={() => closeDrawer("main")}
          onSignOut={props.onSignOut}
          route={route}
          scrollRegionRef={drawerScrollRef}
          settings={props.settings}
        />
      ) : undefined}
    </div>
  );
}
