import { designToken } from "@ekklesia/design-tokens";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { DashboardDestination, DashboardRoute } from "../dashboard-routes.js";
import { DISCOVER_CHILD_VIEWS } from "../dashboard-routes.js";
import type {
  DashboardNavigation,
  DashboardNavigationEntry,
  DashboardNavigationGroup,
  DashboardSettings,
} from "../host-protocol.js";
import type { InstallationPresentation } from "../installation-protocol.js";
import { moduleDestination, resolveModuleRoute } from "../module-navigation.js";
import { parseReturnTarget } from "../return-target.js";
import { shownName, sidebarBrand } from "./branding.js";
import { DashboardLink } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";
import { EntryIcon, GroupIcon, ModuleIcon } from "./module-icon.js";
import { useNavTooltip } from "./NavTooltip.js";
import { ProductIcon } from "./product-identity.js";
import {
  DISCOVER_VIEW_TITLE,
  hasVisibleSettings,
  isAccessRoute,
  isSettingsRoute,
  navigableModuleSettings,
  opensPermissionReview,
  SETTINGS_SECTION_COPY,
  settingsSectionDestination,
} from "./settings-catalog.js";
import { ShellIcon, type ShellIconName } from "./shell-icons.js";

/**
 * How a navigation surface presents itself. `collapsed` is the desktop sidebar's icon-only mode;
 * `compact` is the phone drawer, which always shows labels and uses larger touch targets.
 */
export interface NavigationPresentation {
  readonly collapsed: boolean;
  readonly compact: boolean;
}

/** The control height for this presentation: the medium control on desktop, the large one in the
 * drawer, so a fingertip has room (WCAG 2.2 §2.5.8 asks for 24px; this is 40px and 48px). */
export function controlHeight(presentation: NavigationPresentation): string {
  return designToken(presentation.compact ? "control.height-lg" : "control.height-md");
}

/** A logo at least this many times as wide as it is tall is a wordmark: beside the name it would
 * shrink to a sliver, so the two stack instead (see `ShellBrand`). */
export const WIDE_LOGO_RATIO = 2;

/**
 * The church's identity card at the top of the navigation (ADR 0058, ADR 0102 §9, DESIGN.md §4.2):
 * its name, a logo, or both, as Settings → Branding chooses. Which of the church's two logos shows
 * is `sidebarBrand`'s choice (ADR 0133): the one a logo-only choice names, the compact logo beside the
 * name or on the collapsed rail, each standing in for the other when it is the only one. The full
 * logo alone may use the row's whole width.
 *
 * Until the church sets its own, the product's name and icon stand in for them, as `sidebarBrand`
 * decides (ADR 0144); the icon takes the theme's accent colour.
 *
 * When there is nothing to show — the choice is `hidden`, or nothing it would show is set — there is
 * no card at all: nothing is rendered, so it takes no space. On the collapsed rail only a logo fits.
 * The church's logo is only ever an
 * image (ADR 0102 §9), and one that fails to load, because it was replaced since this page read it,
 * is dropped rather than shown broken. It is not a heading; each page's own title is.
 *
 * A logo keeps its own shape: never cropped, stretched, or enlarged past the file's own size. Beside
 * the name it shares the row, unless it is a wordmark (`WIDE_LOGO_RATIO`), which goes above the name
 * at the full width of the card.
 *
 * Settings → Branding draws its previews with this same card (`decorative`), so a preview can never
 * show something the sidebar wouldn't.
 */
export function ShellBrand(props: {
  readonly presentation: InstallationPresentation;
  readonly collapsed: boolean;
  /** A miniature inside a preview: its container is hidden from assistive technology, and it has no
   * test ids of its own, so a test of the real sidebar never finds it. */
  readonly decorative?: boolean;
}): ReactElement | null {
  const [brokenLogo, setBrokenLogo] = useState<string | undefined>(undefined);
  const [wideLogo, setWideLogo] = useState<string | undefined>(undefined);
  const brand = sidebarBrand(props.presentation, props.collapsed);
  const logoUrl = brand?.logoUrl !== brokenLogo ? brand?.logoUrl : undefined;
  const name = brand?.name;
  const productIcon = brand?.productIcon === true;
  if (logoUrl === undefined && name === undefined && !productIcon) {
    return null;
  }
  const testId = (id: string): string | undefined => (props.decorative === true ? undefined : id);
  const stacked = logoUrl !== undefined && name !== undefined && wideLogo === logoUrl;
  // A preview sits inside a form control's label, which may hold only phrasing content.
  const Card = props.decorative === true ? "span" : "div";
  return (
    <Card
      className="ek-shell-brand"
      data-brand={
        logoUrl === undefined && !productIcon ? "name" : name === undefined ? "logo" : "both"
      }
      data-logo={productIcon ? "product" : logoUrl === undefined ? undefined : brand?.logo}
      data-stacked={stacked ? "true" : undefined}
      data-testid={testId("shell-brand")}
    >
      {logoUrl === undefined ? undefined : (
        <img
          // Beside the name, the logo repeats it; alone, it stands for it.
          alt={
            props.decorative === true || name !== undefined ? "" : (props.presentation.name ?? "")
          }
          className="ek-shell-brand__logo"
          data-testid={testId("shell-brand-logo")}
          decoding="async"
          onError={() => setBrokenLogo(logoUrl)}
          onLoad={(event) => {
            const { naturalHeight, naturalWidth } = event.currentTarget;
            setWideLogo(
              naturalHeight > 0 && naturalWidth >= WIDE_LOGO_RATIO * naturalHeight
                ? logoUrl
                : undefined,
            );
          }}
          src={logoUrl}
        />
      )}
      {productIcon ? (
        <ProductIcon
          className="ek-shell-brand__product-icon"
          {...(props.decorative === true || name !== undefined
            ? {}
            : { label: shownName(props.presentation) ?? "" })}
          {...(props.decorative === true ? {} : { testId: "shell-brand-product-icon" })}
        />
      ) : undefined}
      {name === undefined ? undefined : (
        <span
          className="ek-shell-brand__name"
          data-testid={testId("shell-brand-name")}
          title={props.decorative === true ? undefined : name}
        >
          {name}
        </span>
      )}
    </Card>
  );
}

/**
 * One navigation item: a real link (ADR 0057) laid out by the shell stylesheet.
 *
 * - `current` is the open page: `aria-current="page"`, a selected background, and weight.
 * - `ancestor` is the parent of the open page — Discover while Installed is open, a module while one
 *   of its pages is — drawn in the primary text colour with an accent icon but no fill, so parent and
 *   child are never both "selected" and the relationship still reads at a glance.
 * - `child` is an item beneath a parent: text only, indented past the parent's label, and — on
 *   desktop — a smaller control, so it is clearly subordinate. In the drawer it keeps the large touch
 *   target.
 * - `disclosure` marks an item that opens in place into the items beneath it, with a chevron that
 *   points down while they are showing. It is decorative: the nested list itself, named by its
 *   parent, carries the structure for assistive technology.
 *
 * Collapsed, every item has one square geometry, centred on the rail by the stylesheet, whatever its
 * level.
 */
function NavigationItem(props: {
  readonly destination: DashboardDestination;
  readonly label: string;
  /** A shell icon by name, a module's own icon, or none — a child item is text beneath its parent
   * unless the module declared an icon for that entry (ADR 0069). */
  readonly icon?: ShellIconName | ReactElement;
  readonly current: boolean;
  readonly ancestor?: boolean;
  readonly child?: boolean;
  readonly disclosure?: "open" | "closed";
  /** How many things wait there, and what they are. None is drawn as nothing. */
  readonly count?: { readonly value: number; readonly label: string };
  /** Marks the item as a module's own link, so focus can be put back on it. */
  readonly moduleId?: string;
  /** Where a page opened from here comes back to (`?return=`, ADR 0063). */
  readonly returnTo?: DashboardDestination;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  readonly onNavigate?: () => void;
  readonly testId: string;
}): ReactElement {
  const { presentation } = props;
  const { tooltip, triggerProps } = useNavTooltip(props.label, presentation.collapsed);
  const style: CSSProperties = {
    minHeight:
      props.child && !presentation.compact
        ? designToken("control.height-sm")
        : controlHeight(presentation),
  };
  return (
    <li>
      <DashboardLink
        className="ek-shell-nav-item"
        current={props.current}
        dataAttributes={{
          "data-nav-ancestor": props.ancestor && !props.current ? "" : undefined,
          "data-nav-level": props.child ? "child" : undefined,
          "data-nav-module": props.moduleId,
        }}
        data-testid={props.testId}
        history={props.history}
        {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
        style={style}
        {...(props.returnTo ? { returnTo: props.returnTo } : {})}
        to={props.destination}
        {...triggerProps}
      >
        {props.icon === undefined ? undefined : typeof props.icon === "string" ? (
          <ShellIcon name={props.icon} />
        ) : (
          props.icon
        )}
        <span
          className={
            presentation.collapsed ? "ek-shell-visually-hidden" : "ek-shell-nav-item__label"
          }
          data-nav-label=""
        >
          {props.label}
        </span>
        {props.count === undefined || props.count.value === 0 ? undefined : (
          <>
            {presentation.collapsed ? undefined : (
              <span
                aria-hidden="true"
                className="ek-shell-nav-item__count"
                data-testid={`${props.testId}-count`}
              >
                {props.count.value}
              </span>
            )}
            <span className="ek-shell-visually-hidden">, {props.count.label}</span>
          </>
        )}
        {props.disclosure === undefined || presentation.collapsed ? undefined : (
          <span
            className="ek-shell-nav-item__disclosure"
            data-open={props.disclosure === "open" ? "true" : "false"}
            data-testid={`${props.testId}-disclosure`}
          >
            <ShellIcon name="disclosure" size={16} />
          </span>
        )}
      </DashboardLink>
      {tooltip}
    </li>
  );
}

/**
 * One module, with its own icon (manifest v9, ADR 0063), as a link to its landing view.
 *
 * It is the current item whenever the open page is the module's — its root, a page, or a route beneath
 * one. Its pages are not listed here: they belong to the module's own navigation (ADR 0068), which
 * `NavigationList` draws for a module that declares any. A module that declares none is opened from
 * this item and the global navigation stays (ADR 0069). Its address is its own — a group is never
 * part of it (ADR 0067).
 */
function ModuleItem(props: {
  readonly entry: DashboardNavigationEntry;
  readonly route: DashboardRoute;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  readonly onNavigate?: () => void;
  /** Called after `onNavigate` with the module that was chosen, so the list can tell whether the
   * sidebar is about to change character (a module with pages) or stay as it is (one without). */
  readonly onChoose?: (entry: DashboardNavigationEntry) => void;
}): ReactElement {
  const { entry, route, presentation } = props;
  const moduleId = entry.descriptor.id;
  const resolution =
    route.kind === "module" && route.moduleId === moduleId
      ? resolveModuleRoute(entry.pages, route.path)
      : undefined;
  return (
    <NavigationItem
      current={resolution !== undefined}
      destination={moduleDestination(moduleId)}
      history={props.history}
      icon={<ModuleIcon icon={entry.icon} />}
      label={entry.name}
      moduleId={moduleId}
      onNavigate={() => {
        props.onNavigate?.();
        props.onChoose?.(entry);
      }}
      presentation={presentation}
      testId={`select-${moduleId}`}
    />
  );
}

/** Whether the open page belongs to one of these modules — at its root, a page, or beneath one. */
function containsOpenModule(
  entries: readonly DashboardNavigationEntry[],
  route: DashboardRoute,
): boolean {
  return (
    route.kind === "module" &&
    entries.some(
      (entry) =>
        entry.descriptor.id === route.moduleId &&
        resolveModuleRoute(entry.pages, route.path) !== undefined,
    )
  );
}

/** Which groups are folded shut in this browser, and how to fold or open one (ADR 0067). Personal
 * and per-browser: it never changes the installation's navigation. */
export interface NavigationExpansion {
  readonly collapsed: ReadonlySet<string>;
  readonly toggle: (groupId: string) => void;
}

/** Read by assistive technology after a group's name while the open page is inside it. */
const CONTAINS_CURRENT = ", contains the current page";

/**
 * An administrator's navigation group, expanded sidebar and phone drawer (ADR 0067): a folder that
 * opens and closes in place, holding its modules — and, beneath an open module, that module's own
 * pages. Three levels, each indented past the one above: **group**, **module**, **page**.
 *
 * The group is a disclosure button (`aria-expanded`, `aria-controls`), never a link: a group is not a
 * page and has no address. Whether it is open is this browser's own choice and changes nobody else's
 * navigation. The open page's ancestors read as ancestors — the page filled, its module in the
 * primary colour and bold, its group with an accent icon — so no two levels look "selected". A group
 * folded shut while the open page is inside it is drawn as the place the open page lives, and says
 * so to assistive technology, so where the person is never disappears.
 */
function GroupItem(props: {
  readonly group: DashboardNavigationGroup;
  readonly route: DashboardRoute;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  readonly expansion: NavigationExpansion;
  readonly onNavigate?: () => void;
  readonly onChoose?: (entry: DashboardNavigationEntry) => void;
}): ReactElement {
  const { group, presentation } = props;
  const listId = useId();
  const open = !props.expansion.collapsed.has(group.id);
  const containsCurrent = containsOpenModule(group.modules, props.route);
  return (
    <li data-testid={`group-${group.id}`}>
      <button
        aria-controls={listId}
        aria-expanded={open}
        className="ek-button ek-focusable ek-button--quiet ek-shell-nav-item ek-shell-nav-group"
        data-nav-group-state={
          containsCurrent ? (open ? "ancestor" : "contains-current") : undefined
        }
        data-testid={`group-toggle-${group.id}`}
        onClick={() => props.expansion.toggle(group.id)}
        style={{ minHeight: controlHeight(presentation) }}
        type="button"
      >
        <GroupIcon icon={group.icon} />
        <span className="ek-shell-nav-item__label" data-nav-label="">
          {group.label}
        </span>
        {containsCurrent && !open ? (
          <span className="ek-shell-visually-hidden">{CONTAINS_CURRENT}</span>
        ) : undefined}
        <span
          className="ek-shell-nav-item__disclosure"
          data-open={open ? "true" : "false"}
          data-testid={`group-toggle-${group.id}-disclosure`}
        >
          <ShellIcon name="disclosure" size={16} />
        </span>
      </button>
      <ul
        aria-label={group.label}
        className="ek-shell-nav__group ek-shell-nav__members"
        data-testid={`group-members-${group.id}`}
        hidden={!open}
        id={listId}
        style={{ listStyle: "none" }}
      >
        {group.modules.map((entry) => (
          <ModuleItem
            entry={entry}
            history={props.history}
            key={`${entry.descriptor.id}@${entry.descriptor.version}`}
            {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
            {...(props.onChoose ? { onChoose: props.onChoose } : {})}
            presentation={presentation}
            route={props.route}
          />
        ))}
      </ul>
    </li>
  );
}

interface FlyoutAnchor {
  readonly left: number;
  readonly top: number;
  readonly maxHeight: number;
}

/** One link in a rail menu: where it goes, what it is called, and whether it is the open page. */
interface RailMenuEntry {
  readonly key: string;
  readonly testId: string;
  readonly to: DashboardDestination;
  readonly label: string;
  readonly icon?: ReactElement | undefined;
  readonly current: boolean;
  /** Called after the menu closes and the list's own `onNavigate` has run. */
  readonly onSelect?: () => void;
}

/**
 * One icon in the collapsed rail that opens a small menu of links beside it: an administrator's
 * navigation group and its modules (ADR 0067), or — inside a module that declares pages — the module
 * and its pages (ADR 0068).
 *
 * The rail stays collapsed: choosing a link opens it and closes the menu, and nothing about the
 * sidebar's mode changes. The menu follows the WAI-ARIA menu button pattern, as the account menu does
 * (ADR 0058) — the trigger says it opens a menu and whether it is open; opening moves focus to the
 * first module (or the last, from ArrowUp); the arrows, Home, and End move; Escape closes it and
 * returns focus to the group; Tab or a press outside closes it. Each module is a real link, so it
 * can still be opened in a new tab. While the open page is among its links, the icon is the rail's
 * current item and says so to assistive technology, and that link is marked in the menu.
 */
function RailMenu(props: {
  readonly label: string;
  readonly icon: ReactElement;
  readonly entries: readonly RailMenuEntry[];
  readonly containsCurrent: boolean;
  readonly itemTestId: string;
  readonly toggleTestId: string;
  readonly flyoutTestId: string;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  readonly onNavigate?: () => void;
}): ReactElement {
  const [anchor, setAnchor] = useState<FlyoutAnchor | undefined>(undefined);
  const [initialFocus, setInitialFocus] = useState<"first" | "last">("first");
  const open = anchor !== undefined;
  const wrapperRef = useRef<HTMLLIElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLAnchorElement | null)[]>([]);
  const menuId = useId();
  const triggerId = useId();
  const { containsCurrent } = props;
  const { tooltip, triggerProps } = useNavTooltip(props.label, !open);

  const close = useCallback((returnFocus: boolean) => {
    setAnchor(undefined);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const openMenu = (focus: "first" | "last"): void => {
    const trigger = triggerRef.current;
    if (!trigger) {
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const viewport = trigger.ownerDocument.defaultView?.innerHeight ?? 0;
    const margin = 8;
    setInitialFocus(focus);
    setAnchor({
      left: rect.right + margin,
      maxHeight: Math.max(160, viewport - Math.max(rect.top, margin) - margin),
      top: Math.max(rect.top, margin),
    });
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const items = itemRefs.current.filter((item): item is HTMLAnchorElement => item !== null);
    (initialFocus === "last" ? items.at(-1) : items[0])?.focus();
  }, [initialFocus, open]);

  // A press anywhere outside the group and its menu dismisses the menu, leaving focus alone; so
  // does the window changing size, which would leave it beside nothing.
  useEffect(() => {
    const owner = wrapperRef.current?.ownerDocument;
    if (!open || !owner) {
      return;
    }
    const dismiss = (event: Event): void => {
      if (!(event.target instanceof Node) || !wrapperRef.current?.contains(event.target)) {
        setAnchor(undefined);
      }
    };
    const resize = (): void => setAnchor(undefined);
    owner.addEventListener("pointerdown", dismiss);
    owner.defaultView?.addEventListener("resize", resize);
    return () => {
      owner.removeEventListener("pointerdown", dismiss);
      owner.defaultView?.removeEventListener("resize", resize);
    };
  }, [open]);

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = itemRefs.current.filter((item): item is HTMLAnchorElement => item !== null);
    const index = items.indexOf(event.target as HTMLAnchorElement);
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
      setAnchor(undefined);
    }
  };

  return (
    <li data-testid={props.itemTestId} ref={wrapperRef}>
      <button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        className="ek-button ek-focusable ek-button--quiet ek-shell-nav-item ek-shell-nav-group"
        data-nav-group-state={containsCurrent ? "contains-current" : undefined}
        data-testid={props.toggleTestId}
        id={triggerId}
        onClick={() => (open ? close(false) : openMenu("first"))}
        ref={triggerRef}
        style={{ minHeight: controlHeight(props.presentation) }}
        type="button"
        {...triggerProps}
        onKeyDown={(event) => {
          triggerProps.onKeyDown(event);
          if (event.key === "ArrowDown" || event.key === "ArrowRight") {
            event.preventDefault();
            openMenu("first");
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            openMenu("last");
          }
        }}
      >
        {props.icon}
        <span className="ek-shell-visually-hidden" data-nav-label="">
          {props.label}
          {containsCurrent ? CONTAINS_CURRENT : ""}
        </span>
      </button>
      {tooltip}
      {anchor === undefined ? undefined : (
        <div
          className="ek-shell-flyout"
          data-testid={props.flyoutTestId}
          style={{ left: anchor.left, maxHeight: anchor.maxHeight, top: anchor.top }}
        >
          <p aria-hidden="true" className="ek-shell-flyout__caption">
            {props.label}
          </p>
          <div
            aria-labelledby={triggerId}
            className="ek-shell-menu__items"
            id={menuId}
            onKeyDown={onMenuKeyDown}
            role="menu"
          >
            {props.entries.map((entry, index) => (
              <DashboardLink
                className="ek-shell-menu__item"
                current={entry.current}
                data-testid={entry.testId}
                history={props.history}
                key={entry.key}
                onNavigate={() => {
                  setAnchor(undefined);
                  props.onNavigate?.();
                  entry.onSelect?.();
                }}
                ref={(element: HTMLAnchorElement | null) => {
                  itemRefs.current[index] = element;
                }}
                role="menuitem"
                style={{ minHeight: controlHeight({ collapsed: false, compact: false }) }}
                tabIndex={-1}
                to={entry.to}
              >
                {entry.icon}
                <span className="ek-shell-nav-item__label">{entry.label}</span>
              </DashboardLink>
            ))}
          </div>
        </div>
      )}
    </li>
  );
}

/** An administrator's navigation group in the collapsed rail (ADR 0067): one icon, a menu of its
 * modules. */
function GroupRailItem(props: {
  readonly group: DashboardNavigationGroup;
  readonly route: DashboardRoute;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  readonly onNavigate?: () => void;
  readonly onChoose?: (entry: DashboardNavigationEntry) => void;
}): ReactElement {
  const { group, route } = props;
  return (
    <RailMenu
      containsCurrent={containsOpenModule(group.modules, route)}
      entries={group.modules.map((entry) => ({
        current:
          route.kind === "module" &&
          route.moduleId === entry.descriptor.id &&
          resolveModuleRoute(entry.pages, route.path) !== undefined,
        icon: <ModuleIcon icon={entry.icon} />,
        key: `${entry.descriptor.id}@${entry.descriptor.version}`,
        label: entry.name,
        ...(props.onChoose ? { onSelect: () => props.onChoose?.(entry) } : {}),
        testId: `group-flyout-${group.id}-${entry.descriptor.id}`,
        to: moduleDestination(entry.descriptor.id),
      }))}
      flyoutTestId={`group-flyout-${group.id}`}
      history={props.history}
      icon={<GroupIcon icon={group.icon} />}
      itemTestId={`group-${group.id}`}
      label={group.label}
      {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
      presentation={props.presentation}
      toggleTestId={`group-toggle-${group.id}`}
    />
  );
}

/**
 * Whether the person has stepped out of the open module's own navigation to look at every module
 * (ADR 0068). It is presentation state only: it never changes the address, and the shell clears it
 * whenever a different page opens.
 */
export interface NavigationContext {
  readonly released: boolean;
  /** Back: show the global navigation, leaving the address as it is. */
  readonly release: () => void;
  /** A module was chosen in the global navigation: show its own navigation again. */
  readonly resume: () => void;
}

/** The module the open page belongs to, when the Dashboard shows its own navigation: a module this
 * person can open (the server lists only running ones) **that declares at least one page**, and a
 * route the module owns — or that module's own Settings page when it was opened from the module (a
 * `?return=` naming one of its routes, which `usableReturnTarget` has already checked against what is
 * running). A Settings page reached any other way is a platform page and keeps the global navigation.
 *
 * A module that declares no pages — every manifest v8 module, and a v9 one that omits them — is a
 * single page: there is nothing to move between, so its navigation would be a header over one entry.
 * It never has a module context; it is opened and selected in the global navigation, and its Settings
 * is reached through global Settings (ADR 0069). Having Settings does not make a module multi-page. */
export function focusedModule(
  navigation: DashboardNavigation,
  route: DashboardRoute,
  returnTarget?: string,
): DashboardNavigationEntry | undefined {
  const moduleId =
    route.kind === "module"
      ? route.moduleId
      : route.kind === "module-settings"
        ? moduleOfReturnTarget(returnTarget, route.moduleId)
        : undefined;
  if (moduleId === undefined) {
    return undefined;
  }
  const entries = [...navigation.groups.flatMap((group) => group.modules), ...navigation.ungrouped];
  const entry = entries.find((candidate) => candidate.descriptor.id === moduleId);
  if (entry === undefined || entry.pages.length === 0) {
    return undefined;
  }
  if (route.kind === "module") {
    return resolveModuleRoute(entry.pages, route.path) === undefined ? undefined : entry;
  }
  return entry;
}

/** `moduleId` when `returnTarget` is a canonical address of that same module. */
function moduleOfReturnTarget(
  returnTarget: string | undefined,
  moduleId: string,
): string | undefined {
  const destination = parseReturnTarget(returnTarget);
  return destination?.kind === "module" && destination.moduleId === moduleId ? moduleId : undefined;
}

/** One entry of a module's own navigation: its landing view, or a declared page (ADR 0069). */
interface ModuleEntry {
  readonly key: string;
  readonly testId: string;
  readonly to: DashboardDestination;
  readonly label: string;
  /** The entry's own Lucide icon, or none: text only (ADR 0069). */
  readonly icon?: ReactElement | undefined;
  readonly current: boolean;
}

/** The landing entry's key. Not a valid page id (those cannot start with an underscore), so it can
 * never collide with a declared page. */
const LANDING_KEY = "_landing";

export interface NavigationListProps {
  readonly id: string;
  readonly navigation: DashboardNavigation;
  readonly route: DashboardRoute;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  /** Which Settings destinations this person may see (ADR 0061). */
  readonly settings: DashboardSettings | "unavailable";
  /** Which groups are folded shut in this browser (ADR 0067). Shared by the sidebar and the
   * drawer, so both show the same thing. */
  readonly expansion: NavigationExpansion;
  /** Whether the person stepped out of the open module's own navigation (ADR 0068). */
  readonly context: NavigationContext;
  /** The validated `?return=` of the open page, if any: what ties a module's Settings page to the
   * module it was opened from. */
  readonly returnTarget?: string | undefined;
  /** Called once a destination is chosen, for the drawer to close. */
  readonly onNavigate?: () => void;
}

/**
 * Discover in the Settings navigation (ADR 0064): one item that opens Discover's own page, where
 * modules are found and installed, and — while any Discover page is open — shows Installed beneath
 * it as its child (ADR 0127). Exactly one item is the current page: Discover on its own
 * page, or the open child, with Discover marked as that child's parent. Collapsed, the rail shows
 * Discover alone, current for every Discover page; its child needs the label the rail has no room
 * for. How many updates there are is said beside Installed, or beside Discover while that is hidden.
 */
function DiscoverNavigation(props: {
  readonly id: string;
  readonly route: DashboardRoute;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  readonly onNavigate?: () => void;
  readonly updates: number;
}): ReactElement {
  const onNavigate = props.onNavigate ? { onNavigate: props.onNavigate } : {};
  const { route, presentation, updates } = props;
  const count = { label: updates === 1 ? "1 update" : `${updates} updates`, value: updates };
  const openView = route.kind === "discover" ? route.view : undefined;
  const showChildren = openView !== undefined && !presentation.collapsed;
  const copy = SETTINGS_SECTION_COPY.discover;
  return (
    <>
      <NavigationItem
        ancestor={showChildren && openView !== "browse"}
        {...(showChildren ? {} : { count })}
        current={openView !== undefined && (openView === "browse" || !showChildren)}
        destination={settingsSectionDestination("discover")}
        disclosure={showChildren ? "open" : "closed"}
        history={props.history}
        icon={copy.icon}
        label={copy.label}
        {...onNavigate}
        presentation={presentation}
        testId="select-settings-discover"
      />
      {showChildren ? (
        <li>
          <ul
            aria-label={copy.label}
            className="ek-shell-nav__group ek-shell-nav__children"
            data-testid="discover-subnavigation"
            style={{ listStyle: "none" }}
          >
            {DISCOVER_CHILD_VIEWS.map((view) => (
              <NavigationItem
                child
                {...(view === "installed" ? { count } : {})}
                current={openView === view}
                destination={{ kind: "discover", view }}
                history={props.history}
                key={view}
                label={DISCOVER_VIEW_TITLE[view]}
                {...onNavigate}
                presentation={presentation}
                testId={`select-discover-${view}`}
              />
            ))}
          </ul>
        </li>
      ) : undefined}
    </>
  );
}

/**
 * Roles & Access in the Settings navigation (ADR 0097 design §2.1, §2.4): one item that opens its
 * overview, with Roles and Permission review beneath it, as Discover's children are, while any Roles
 * & Access page is open: Roles when the Settings response lets the viewer read roles, and Permission
 * review when it lets them review (`access.review`, task 19d). Exactly one item is current: Roles for
 * Roles, a role, and a new role; Permission review for it and for one permission waiting; Roles &
 * Access for its overview and for an Account's access, which no item lists. Never a count: the
 * navigation asks nothing.
 */
function AccessNavigation(props: {
  readonly route: DashboardRoute;
  readonly settings: DashboardSettings;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  readonly onNavigate?: () => void;
}): ReactElement {
  const onNavigate = props.onNavigate ? { onNavigate: props.onNavigate } : {};
  const { route, presentation } = props;
  const roles = props.settings.access.roles;
  const review = opensPermissionReview(props.settings);
  const inRoles =
    roles &&
    (route.kind === "access-roles" ||
      route.kind === "access-role" ||
      route.kind === "access-role-new");
  const inReview =
    review && (route.kind === "access-review" || route.kind === "access-review-item");
  const open =
    (route.kind === "settings-section" && route.section === "access") ||
    isAccessRoute(route.kind) ||
    (route.kind === "account-link" && route.page === "access-account");
  const hasChildren = roles || review;
  const showChildren = open && hasChildren && !presentation.collapsed;
  const inChild = showChildren && (inRoles || inReview);
  const copy = SETTINGS_SECTION_COPY.access;
  return (
    <>
      <NavigationItem
        ancestor={inChild}
        current={open && !inChild}
        destination={settingsSectionDestination("access")}
        {...(hasChildren ? { disclosure: showChildren ? "open" : "closed" } : {})}
        history={props.history}
        icon={copy.icon}
        label={copy.label}
        {...onNavigate}
        presentation={presentation}
        testId="select-settings-access"
      />
      {showChildren ? (
        <li>
          <ul
            aria-label={copy.label}
            className="ek-shell-nav__group ek-shell-nav__children"
            data-testid="access-subnavigation"
            style={{ listStyle: "none" }}
          >
            {roles ? (
              <NavigationItem
                child
                current={inRoles}
                destination={{ kind: "access-roles" }}
                history={props.history}
                label="Roles"
                {...onNavigate}
                presentation={presentation}
                testId="select-access-roles"
              />
            ) : undefined}
            {review ? (
              <NavigationItem
                child
                current={inReview}
                destination={{ kind: "access-review" }}
                history={props.history}
                label="Permission review"
                {...onNavigate}
                presentation={presentation}
                testId="select-access-review"
              />
            ) : undefined}
          </ul>
        </li>
      ) : undefined}
    </>
  );
}

/**
 * Settings, in the same sidebar as everything else (DESIGN.md §4.2, ADR 0061): one Settings item
 * after the modules, which — while a Settings page is open — expands in place into the platform's
 * own sections and each module's settings. The rest of the navigation stays where it was, so leaving
 * Settings is one click on any other item, and the hierarchy is identical in the phone drawer.
 *
 * Only what the server said this person may see is listed, and nothing at all when that is nothing:
 * no Settings link leads to a page of things they cannot change.
 */
function SettingsNavigation(props: {
  readonly id: string;
  readonly settings: DashboardSettings | "unavailable";
  readonly route: DashboardRoute;
  readonly history: HostHistory;
  readonly presentation: NavigationPresentation;
  readonly onNavigate?: () => void;
}): ReactElement | null {
  if (!hasVisibleSettings(props.settings) || props.settings === "unavailable") {
    return null;
  }
  const { route, settings } = props;
  const onNavigate = props.onNavigate ? { onNavigate: props.onNavigate } : {};
  const open = isSettingsRoute(route.kind);
  const modules = navigableModuleSettings(settings);
  const collapsed = props.presentation.collapsed;
  const listStyle = { listStyle: "none", margin: 0, padding: 0 } as const;
  const labelClass = collapsed ? "ek-shell-visually-hidden" : "ek-shell-nav__group-label";
  return (
    <section data-testid="settings-navigation">
      {collapsed ? <div aria-hidden="true" className="ek-shell-nav__divider" /> : undefined}
      <ul className="ek-shell-nav__group" style={listStyle}>
        <NavigationItem
          ancestor={open && route.kind !== "settings"}
          current={route.kind === "settings"}
          destination={{ kind: "settings" }}
          disclosure={open ? "open" : "closed"}
          history={props.history}
          icon="settings"
          label="Settings"
          {...onNavigate}
          presentation={props.presentation}
          testId="select-settings"
        />
      </ul>
      {open ? (
        <div
          className={collapsed ? undefined : "ek-shell-nav__nested"}
          data-testid="settings-subnavigation"
        >
          {settings.sections.length > 0 ? (
            <>
              <h3 className={labelClass} id={`${props.id}-settings-platform`}>
                Platform
              </h3>
              <ul
                aria-labelledby={`${props.id}-settings-platform`}
                className="ek-shell-nav__group"
                style={listStyle}
              >
                {settings.sections.map((section) =>
                  section === "access" ? (
                    <AccessNavigation
                      history={props.history}
                      key={section}
                      {...onNavigate}
                      presentation={props.presentation}
                      route={route}
                      settings={settings}
                    />
                  ) : section === "discover" ? (
                    <DiscoverNavigation
                      history={props.history}
                      id={props.id}
                      key={section}
                      {...onNavigate}
                      presentation={props.presentation}
                      route={route}
                      updates={settings.updates}
                    />
                  ) : (
                    <NavigationItem
                      // An Account's details sits beneath Accounts, which no item lists: Accounts
                      // is current there too (design §2.1).
                      current={
                        (route.kind === "settings-section" && route.section === section) ||
                        (section === "accounts" &&
                          (route.kind === "account-details" ||
                            (route.kind === "account-link" && route.page === "account-details")))
                      }
                      destination={settingsSectionDestination(section)}
                      history={props.history}
                      icon={SETTINGS_SECTION_COPY[section].icon}
                      key={section}
                      label={SETTINGS_SECTION_COPY[section].label}
                      {...onNavigate}
                      presentation={props.presentation}
                      testId={`select-settings-${section}`}
                    />
                  ),
                )}
              </ul>
            </>
          ) : undefined}
          {modules.length > 0 ? (
            <>
              <h3 className={labelClass} id={`${props.id}-settings-modules`}>
                Modules
              </h3>
              <ul
                aria-labelledby={`${props.id}-settings-modules`}
                className="ek-shell-nav__group"
                style={listStyle}
              >
                {modules.map((module) => (
                  <NavigationItem
                    current={route.kind === "module-settings" && route.moduleId === module.id}
                    destination={{ kind: "module-settings", moduleId: module.id }}
                    history={props.history}
                    icon="module"
                    key={module.id}
                    label={module.name}
                    {...onNavigate}
                    presentation={props.presentation}
                    testId={`select-module-settings-${module.id}`}
                  />
                ))}
              </ul>
            </>
          ) : undefined}
        </div>
      ) : undefined}
    </section>
  );
}

/** The back arrow in the collapsed rail: the same button, named by its tooltip, "Back". */
function CollapsedBack(props: {
  readonly presentation: NavigationPresentation;
  readonly onClick: () => void;
}): ReactElement {
  const { tooltip, triggerProps } = useNavTooltip("Back", true);
  return (
    <>
      <button
        aria-label="Back to modules"
        className="ek-button ek-focusable ek-button--quiet ek-shell-nav-item ek-shell-nav-back"
        data-testid="navigation-all-modules"
        onClick={props.onClick}
        style={{ minHeight: controlHeight(props.presentation) }}
        type="button"
        {...triggerProps}
      >
        <ShellIcon name="allModules" />
      </button>
      {tooltip}
    </>
  );
}

/**
 * The header of a module's own navigation (ADR 0068, ADR 0069): a back arrow and the module's name,
 * as one unit — `← Signage`.
 *
 * The arrow is a **button**, not a link: it opens no page and has no address; it only shows the
 * administrator's arrangement again. Its tooltip is "Back" and its accessible name "Back to
 * modules". The name is **plain text**: it identifies where the person is and is neither a link, a
 * tab stop, nor the current item at any address. The module's landing view is the first entry of the
 * list beneath it, and that entry is what is selected at the module's root.
 */
function FocusedHeader(props: {
  readonly entry: DashboardNavigationEntry;
  readonly presentation: NavigationPresentation;
  readonly onBack: () => void;
}): ReactElement {
  const { entry, presentation } = props;
  const { tooltip, triggerProps } = useNavTooltip("Back", true);
  return (
    <li className="ek-shell-nav-header" data-testid="module-navigation-header">
      <button
        aria-label="Back to modules"
        className="ek-button ek-focusable ek-button--quiet ek-shell-nav-item ek-shell-nav-back"
        data-testid="navigation-all-modules"
        onClick={props.onBack}
        style={{ minHeight: controlHeight(presentation) }}
        type="button"
        {...triggerProps}
      >
        <ShellIcon name="allModules" />
      </button>
      {tooltip}
      <span
        className="ek-shell-nav-title"
        data-testid="module-navigation-title"
        style={{ minHeight: controlHeight(presentation) }}
      >
        <span className="ek-shell-nav-item__label" data-nav-label="">
          {entry.name}
        </span>
      </span>
    </li>
  );
}

/**
 * The Dashboard's one navigation hierarchy, identical in the desktop sidebar and the phone drawer
 * (DESIGN.md §4.6): the Overview first, then the administrator's groups in their order, then the
 * modules in no group, then Settings.
 *
 * The arrangement is the installation's, set in Settings → Navigation (ADR 0067), and the server
 * resolves it: the shell sorts and filters nothing, a disabled module is absent because the server's
 * navigation does not list it (ADR 0028), and a group with nothing in it is not sent. Modules in no
 * group are ordinary top-level items with no heading — "Ungrouped" is a word for the editor, not the
 * sidebar — so an installation with no groups looks exactly as it always has.
 *
 * Collapsed, each group is one icon in the rail that opens a menu of its modules; every other item
 * is its own icon, centred.
 *
 * With no module in it, the list is the Overview and Settings and nothing else. It says nothing about
 * the missing modules: a module can be installed and still have no page of its own, and the sidebar
 * is for going places. The Overview offers Discover to whoever may open it (`OverviewPage`).
 */
export function NavigationList(props: NavigationListProps): ReactElement {
  const { context } = props;
  const focused = context.released
    ? undefined
    : focusedModule(props.navigation, props.route, props.returnTarget);
  const focusedId = focused?.descriptor.id;
  const navRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef<"global" | "module" | undefined>(undefined);
  const lastFocusedId = useRef(focusedId);
  const lastOpenModuleId = useRef<string | undefined>(undefined);
  const [announcement, setAnnouncement] = useState("");
  if (props.route.kind === "module") {
    lastOpenModuleId.current = props.route.moduleId;
  }

  // The navigation changing character is announced, and focus — which was on the control that just
  // went away — is put back on its counterpart: the module's own item after the back arrow, and the
  // module's landing link after choosing it.
  useEffect(() => {
    if (lastFocusedId.current === focusedId) {
      return;
    }
    lastFocusedId.current = focusedId;
    // The landing view is an entry of its own, so it counts beside the declared pages.
    setAnnouncement(
      focused === undefined
        ? "Showing all modules"
        : `Showing ${focused.name} navigation, ${focused.pages.length + 1} pages`,
    );
    const pending = pendingFocus.current;
    pendingFocus.current = undefined;
    const nav = navRef.current;
    if (pending === undefined || nav === null) {
      return;
    }
    const target =
      pending === "global"
        ? (nav.querySelector<HTMLElement>(`[data-nav-module="${lastOpenModuleId.current}"]`) ??
          nav.querySelector<HTMLElement>("[data-nav-group-state]"))
        : (nav.querySelector<HTMLElement>("[data-nav-module]") ??
          nav.querySelector<HTMLElement>("[data-nav-group-state]"));
    if (target !== null && target.closest("[hidden]") === null) {
      target.focus();
    }
  }, [focused, focusedId]);

  const leave = (): void => {
    pendingFocus.current = "global";
    context.release();
  };
  const choose = (): void => {
    pendingFocus.current = undefined;
    context.resume();
    props.onNavigate?.();
  };
  // Focus has somewhere to move only when the sidebar is about to change character, which a module
  // without pages never does (ADR 0069): choosing one keeps the global list, and the link stays.
  const chooseModule = (entry: DashboardNavigationEntry): void => {
    if (entry.pages.length > 0) {
      pendingFocus.current = "module";
    }
  };
  const onNavigate = { onChoose: chooseModule, onNavigate: choose };
  const { collapsed } = props.presentation;
  const listStyle = { listStyle: "none", margin: 0, padding: 0 } as const;
  const live = (
    <div
      aria-atomic="true"
      className="ek-shell-visually-hidden"
      data-testid="navigation-context-announcement"
      role="status"
    >
      {announcement}
    </div>
  );

  if (focused !== undefined) {
    const moduleId = focused.descriptor.id;
    const resolution =
      props.route.kind === "module"
        ? resolveModuleRoute(focused.pages, props.route.path)
        : undefined;
    const keep = props.onNavigate ? { onNavigate: props.onNavigate } : {};
    // The module's own Settings (ADR 0061) — offered only when it has a page this person may open —
    // opened with the module page it came from as the place to return to (ADR 0063).
    const hasSettings = navigableModuleSettings(props.settings).some(
      (module) => module.id === moduleId,
    );
    const settingsOpen = props.route.kind === "module-settings";
    const returnTo =
      props.route.kind === "module" ? props.route : parseReturnTarget(props.returnTarget);
    // The module's landing view is the first selectable entry, then its declared pages in manifest
    // order (ADR 0069). The landing entry is `/<module-id>`, not a page: it has no route of its own.
    const landing: ModuleEntry = {
      current: resolution !== undefined && resolution.page === undefined,
      key: LANDING_KEY,
      label: focused.landingLabel,
      icon: EntryIcon({ icon: focused.landingIcon }),
      testId: `select-${moduleId}`,
      to: moduleDestination(moduleId),
    };
    const pages: readonly ModuleEntry[] = focused.pages.map((page) => ({
      current: resolution?.page?.id === page.id,
      key: page.id,
      label: page.label,
      icon: EntryIcon({ icon: page.icon }),
      testId: `select-${moduleId}-${page.id}`,
      to: moduleDestination(moduleId, page.path),
    }));
    return (
      <>
        <nav
          aria-label="Dashboard"
          className="ek-shell-nav"
          data-nav-context="module"
          data-testid="module-focused-navigation"
          id={props.id}
          ref={navRef}
        >
          {collapsed ? (
            <ul className="ek-shell-nav__group" style={listStyle}>
              <li className="ek-shell-nav-header" data-testid="module-navigation-header">
                <CollapsedBack onClick={leave} presentation={props.presentation} />
              </li>
            </ul>
          ) : (
            <ul className="ek-shell-nav__group" style={listStyle}>
              <FocusedHeader entry={focused} onBack={leave} presentation={props.presentation} />
            </ul>
          )}
          <ul
            className="ek-shell-nav__group"
            data-testid={`module-navigation-${moduleId}`}
            style={listStyle}
          >
            {collapsed ? (
              <RailMenu
                containsCurrent={!settingsOpen}
                entries={[landing, ...pages]}
                flyoutTestId={`module-flyout-${moduleId}`}
                history={props.history}
                icon={<ModuleIcon icon={focused.icon} />}
                itemTestId={`module-rail-${moduleId}`}
                label={focused.name}
                {...keep}
                presentation={props.presentation}
                toggleTestId={`module-toggle-${moduleId}`}
              />
            ) : (
              <li>
                <ul
                  aria-label={focused.name}
                  className="ek-shell-nav__group ek-shell-nav__pages"
                  data-testid={`module-subnavigation-${moduleId}`}
                  style={{ listStyle: "none" }}
                >
                  {[landing, ...pages].map((item) => (
                    <NavigationItem
                      child
                      current={item.current}
                      destination={item.to}
                      history={props.history}
                      {...(item.icon ? { icon: item.icon } : {})}
                      key={item.key}
                      label={item.label}
                      {...(item.key === LANDING_KEY ? { moduleId } : {})}
                      {...keep}
                      presentation={props.presentation}
                      testId={item.testId}
                    />
                  ))}
                </ul>
              </li>
            )}
          </ul>
          {hasSettings && returnTo !== undefined && returnTo.kind === "module" ? (
            <>
              <div aria-hidden="true" className="ek-shell-nav__divider" />
              <ul className="ek-shell-nav__group" style={listStyle}>
                <NavigationItem
                  current={settingsOpen}
                  destination={{ kind: "module-settings", moduleId }}
                  history={props.history}
                  icon="settings"
                  label="Settings"
                  {...keep}
                  presentation={props.presentation}
                  returnTo={returnTo}
                  testId={`select-module-settings-${moduleId}`}
                />
              </ul>
            </>
          ) : undefined}
        </nav>
        {live}
      </>
    );
  }

  const { ungrouped } = props.navigation;
  // The server sends no empty group; if one ever arrived, it would still be a heading leading
  // nowhere, so it is not drawn.
  const groups = props.navigation.groups.filter((group) => group.modules.length > 0);
  return (
    <>
      <nav
        aria-label="Dashboard"
        className="ek-shell-nav"
        data-nav-context="global"
        id={props.id}
        ref={navRef}
      >
        <ul className="ek-shell-nav__group" style={listStyle}>
          <NavigationItem
            current={props.route.kind === "overview"}
            destination={{ kind: "overview" }}
            history={props.history}
            icon="overview"
            label="Overview"
            {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
            presentation={props.presentation}
            testId="select-overview"
          />
        </ul>
        {groups.length > 0 || ungrouped.length > 0 ? (
          <ul className="ek-shell-nav__group" data-testid="module-navigation" style={listStyle}>
            {groups.map((group) =>
              collapsed ? (
                <GroupRailItem
                  group={group}
                  history={props.history}
                  key={group.id}
                  {...onNavigate}
                  presentation={props.presentation}
                  route={props.route}
                />
              ) : (
                <GroupItem
                  expansion={props.expansion}
                  group={group}
                  history={props.history}
                  key={group.id}
                  {...onNavigate}
                  presentation={props.presentation}
                  route={props.route}
                />
              ),
            )}
            {ungrouped.map((entry) => (
              <ModuleItem
                entry={entry}
                history={props.history}
                key={`${entry.descriptor.id}@${entry.descriptor.version}`}
                {...onNavigate}
                presentation={props.presentation}
                route={props.route}
              />
            ))}
          </ul>
        ) : undefined}
        <SettingsNavigation
          history={props.history}
          id={props.id}
          {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
          presentation={props.presentation}
          route={props.route}
          settings={props.settings}
        />
      </nav>
      {live}
    </>
  );
}
