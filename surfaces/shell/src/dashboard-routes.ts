/**
 * The Dashboard's URL space (ADR 0057): what each Dashboard path means.
 *
 * Framework-free and free of browser globals, because two programs read it. The shell parses the
 * address bar with it, and `apps/api` serves the Dashboard page at the platform pages it lists, so a
 * refreshed or bookmarked deep link reaches the shell instead of a `404`.
 *
 * Module pages and platform pages share one top-level namespace:
 *
 * ```text
 * /                         Overview
 * /settings                 Settings
 * /settings/<section>       a platform Settings section: general, branding, accounts, access,
 *                           devices, navigation, system
 * /settings/devices/<device-id>            one device's page (ADR 0138 §1)
 * /settings/accounts/<account-id>          an Account's details (ADR 0097 design §3.3)
 * /settings/accounts/~/<encoded>           the same, for an identifier that isn't plain (ADR 0100)
 * /settings/access/accounts/<account-id>   an Account's access (ADR 0097 design §3.5)
 * /settings/access/accounts/~/<encoded>    the same, for an identifier that isn't plain
 * /settings/access/roles    Roles; /settings/access/roles/new a new role; /settings/access/roles/<id>
 *                           one role (design §3.6–§3.8)
 * /settings/access/review   Permission review; /settings/access/review/<permission-id> one
 *                           permission waiting (design §3.14)
 * /settings/discover        Discover itself: finding and installing modules (ADR 0064)
 * /settings/discover/installed   the installed modules and their updates (ADR 0127)
 * /settings/<module-id>     a module's settings (and later its own deeper settings pages)
 * /account                  your account
 * /account/<section>        a personal settings page: appearance, access (Your access)
 * /<module-id>              a module's landing view
 * /<module-id>/<path>       one of its declared pages, or a route beneath one (ADR 0063)
 * ```
 *
 * The server serves the page at `/<module-id>` only for a module that is actually installed with a
 * Dashboard UI, and Core refuses any module whose id is a platform-owned name (`RESERVED_MODULE_IDS`
 * in `@ekklesia/core/modules`), so a module page can never shadow a platform page and an arbitrary
 * root path never becomes one.
 */

import {
  decodeEkklesiaUserId,
  ekklesiaUserIdReference,
  isEkklesiaUserId,
  isPlainEkklesiaUserId,
} from "@ekklesia/module-ui-sdk";
import { isPermissionId } from "./namespaced-identifier.js";

/**
 * The Dashboard's own top-level pages besides the Overview. Reserved whole, including paths no page
 * uses yet, so adding a Settings or Account page needs no server or proxy change. Each is also a
 * reserved module id in Core; `apps/api` tests hold the two lists together.
 */
export const DASHBOARD_PLATFORM_PAGES = Object.freeze(["settings", "account"] as const);

/**
 * The host's top-level namespaces that are **not** Dashboard pages: the API, served assets, and the
 * display host. No address beneath them is ever a Dashboard page or module route, so nothing — a
 * typed URL, a link, or a return target (ADR 0063) — can make the Dashboard treat `/api/…` as a page
 * to open or link to. Together with {@link DASHBOARD_PLATFORM_PAGES} these are exactly Core's
 * reserved top-level names (`RESERVED_TOP_LEVEL_NAMES`); `apps/api` tests hold the lists together.
 */
export const HOST_NAMESPACES = Object.freeze(["api", "assets", "display"] as const);

/**
 * The platform's own Settings sections, in their navigation order (ADR 0061). Every other name under
 * `/settings/` is a module's settings, at `/settings/<module-id>`. Module lifecycle — finding,
 * installing, turning on and off, updating — is Discover, at `/settings/discover/…`; configuring a
 * module is its own `/settings/<module-id>`. Each section name is also a reserved module id in Core,
 * so no module can take one, and `apps/api` tests hold the two lists together.
 */
export const SETTINGS_SECTIONS = Object.freeze([
  "branding",
  "email",
  "accounts",
  "access",
  "devices",
  "navigation",
  "discover",
  "system",
] as const);

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/**
 * Every platform Settings section name, in navigation order (ADR 0061; ADR 0097 §1): with the earlier
 * sections' names ({@link SETTINGS_SECTION_ALIASES}), the names Core reserves
 * (`RESERVED_SETTINGS_NAMES`), so no module can take one. Branding comes first since General joined
 * it (ADR 0129). Email follows Branding (ADR 0107 §1), and Accounts and Roles & Access follow Email.
 *
 * **Authorization is not availability** (ADR 0097 §9, §15): the Settings response may authorize a
 * section this build has no page for yet. The Dashboard shows only {@link SETTINGS_SECTIONS}, the
 * sections it has pages for; a reserved name without a page is `not-found`, never a module's settings
 * and never a permission denial. Task 19b shipped `access`, and 19c `accounts`: every reserved name
 * has its page now.
 */
export const SETTINGS_SECTION_NAMES = Object.freeze([
  "branding",
  "email",
  "accounts",
  "access",
  "devices",
  "navigation",
  "discover",
  "system",
] as const);

export type SettingsSectionName = (typeof SETTINGS_SECTION_NAMES)[number];

/**
 * Earlier Settings sections, each with the section that now holds what it held. Still read, so a
 * bookmark keeps working, and respelled in place to that section's address; never linked to, and
 * never listed. Each stays a reserved name in Core (`RESERVED_SETTINGS_NAMES`), so no module can take
 * an address people already have.
 *
 * - `general`: the church's name, on a page of its own until it joined Branding (ADR 0129).
 * - `displays`: the paired screens, which are devices like any other since rooms and names came to
 *   them (ADR 0138 §1).
 */
export const SETTINGS_SECTION_ALIASES: Readonly<Record<string, SettingsPageSection>> =
  Object.freeze({ displays: "devices", general: "branding" });

/** The sections that are one page each. Discover is a group of views instead. */
export type SettingsPageSection = Exclude<SettingsSection, "discover">;

/**
 * The account area's personal settings pages, in navigation order (ADR 0062). Personal, never
 * church administration: that is Settings. They live beneath `/account/`, so none can collide with a
 * module id and none is reserved.
 */
export const ACCOUNT_SECTIONS = Object.freeze(["appearance", "access"] as const);

export type AccountSection = (typeof ACCOUNT_SECTIONS)[number];

/**
 * Discover's views (ADR 0064). `browse` — finding and installing modules — is Discover's own page,
 * at `/settings/discover` itself; it is never a child of Discover, so it is never listed beneath it.
 * Installed (the installed modules and their updates, ADR 0127) is Discover's one child, beneath
 * `/settings/discover/`, so it can't collide with a module id.
 */
export const DISCOVER_VIEWS = Object.freeze(["browse", "installed"] as const);

export type DiscoverView = (typeof DISCOVER_VIEWS)[number];

/** Discover's children: the views shown beneath it in the navigation, in order. */
export const DISCOVER_CHILD_VIEWS = Object.freeze(["installed"] as const);

export type DiscoverChildView = (typeof DISCOVER_CHILD_VIEWS)[number];

/**
 * The earlier spelling of Discover's own page (ADR 0061). Still read, so a bookmark keeps working,
 * and respelled in place to `/settings/discover`; never linked to.
 */
export const DISCOVER_BROWSE_ALIAS = "browse";

/** The earlier page of updates, which are on Installed now (ADR 0127). Read and respelled likewise. */
export const DISCOVER_UPDATES_ALIAS = "updates";

/** What a Dashboard path means. A path the shell does not understand is `not-found`, never a guess. */
export type DashboardRoute =
  | { readonly kind: "overview" }
  /** `path` is relative to the module's root: `""` for the landing view, `"timelines"`,
   * `"media/sermons/123"`. Whether the module has such a page is the module's declaration's to say,
   * so the shell resolves it against the navigation, not here (ADR 0063). */
  | { readonly kind: "module"; readonly moduleId: string; readonly path: string }
  | { readonly kind: "settings" }
  | { readonly kind: "settings-section"; readonly section: SettingsPageSection }
  | { readonly kind: "discover"; readonly view: DiscoverView }
  | { readonly kind: "module-settings"; readonly moduleId: string }
  /** One device's own page (ADR 0138 §1), by its server-chosen UUID. */
  | { readonly kind: "device"; readonly deviceId: string }
  | { readonly kind: "account" }
  | { readonly kind: "account-section"; readonly section: AccountSection }
  /** One Account's details, under Settings → Accounts (ADR 0097 design §3.3). The id is opaque,
   * and exact: read from its plain or encoded segment (ADR 0100 §8), never decoded twice. */
  | { readonly kind: "account-details"; readonly accountId: string }
  /** An Account's access, under Roles & Access (ADR 0097 design §3.5). The id is opaque. */
  | { readonly kind: "access-account"; readonly accountId: string }
  /**
   * A link to one of those two pages that opens no Account (ADR 0100 §8): an older link whose
   * plain segment isn't plain text, or an encoded segment that isn't valid. `accountId` is the
   * identifier an older link named, when one percent-decoding gives a valid one; the page shows it
   * and offers its current link, which only a person's own choice follows. Never a destination.
   */
  | {
      readonly kind: "account-link";
      readonly page: "account-details" | "access-account";
      readonly reason: "older" | "invalid";
      readonly accountId?: string;
    }
  | { readonly kind: "access-roles" }
  | { readonly kind: "access-role-new" }
  /** One role, by its server-chosen UUID (so it can never be `new`). */
  | { readonly kind: "access-role"; readonly roleId: string }
  /** Permission review (ADR 0097 design §3.14). */
  | { readonly kind: "access-review" }
  /** One permission waiting for review, by its id, read exactly as the path spells it. */
  | { readonly kind: "access-review-item"; readonly permissionId: string }
  | { readonly kind: "not-found" };

/** A route the shell can link to. `not-found` and an Account link that opens nothing are places
 * the shell arrives at, never targets. */
export type DashboardDestination = Exclude<
  DashboardRoute,
  { readonly kind: "not-found" } | { readonly kind: "account-link" }
>;

const platformPages: ReadonlySet<string> = new Set(DASHBOARD_PLATFORM_PAGES);
const hostNamespaces: ReadonlySet<string> = new Set(HOST_NAMESPACES);
const settingsSections: ReadonlySet<string> = new Set(SETTINGS_SECTIONS);
const settingsSectionNames: ReadonlySet<string> = new Set(SETTINGS_SECTION_NAMES);

const discoverChildViews: ReadonlySet<string> = new Set(DISCOVER_CHILD_VIEWS);
const accountSections: ReadonlySet<string> = new Set(ACCOUNT_SECTIONS);

function isSettingsPageSection(value: string): value is SettingsPageSection {
  return value !== "discover" && settingsSections.has(value);
}

function isDiscoverChildView(value: string): value is DiscoverChildView {
  return discoverChildViews.has(value);
}

function isAccountSection(value: string): value is AccountSection {
  return accountSections.has(value);
}

/** The most segments, and characters, a module route may have beneath its root. Generous for detail
 * routes (`media/sermons/123`), bounded so a URL cannot carry anything else. */
export const MODULE_ROUTE_MAX_SEGMENTS = 8;
export const MODULE_ROUTE_MAX_LENGTH = 512;
const MODULE_ROUTE_SEGMENT_PATTERN = /^[A-Za-z0-9._~-]+$/u;

/**
 * Reads a module-relative route (ADR 0063): `""` for the root, otherwise segments of unreserved URL
 * characters joined by `/`, none of them `.` or `..`. One leading `/` is the root's own spelling and
 * is dropped; nothing else is normalized. Anything else — a scheme, a query, a fragment, an empty
 * segment, percent-encoding, a backslash, traversal — is `undefined`, so a route can only ever name a
 * place inside its own module.
 */
export function parseModuleRoute(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const path = value.startsWith("/") ? value.slice(1) : value;
  if (path === "") {
    return "";
  }
  if (path.length > MODULE_ROUTE_MAX_LENGTH) {
    return undefined;
  }
  const segments = path.split("/");
  return segments.length <= MODULE_ROUTE_MAX_SEGMENTS &&
    segments.every(
      (segment) =>
        segment !== "." && segment !== ".." && MODULE_ROUTE_SEGMENT_PATTERN.test(segment),
    )
    ? path
    : undefined;
}

function decodeSegment(segment: string): string | undefined {
  try {
    const decoded = decodeURIComponent(segment);
    return decoded.length > 0 ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads a path into a route.
 *
 * A single top-level segment that is not a platform page names a module's page. The id is only
 * decoded here, never validated against a pattern: the shell compares it with the navigation the
 * server resolved, and an id that matches no entry is an unavailable module, not a malformed URL.
 *
 * Everything below `/<module-id>/` belongs to that module's own pages (`/signage/timelines`, ADR
 * 0063): read here as a module-relative route, and resolved by the shell against the pages the module
 * declares, so a route no page owns is `not-found` there rather than silently showing the module's
 * first page. Settings and Account pages beyond those that exist are `not-found` too. One
 * trailing slash is tolerated, as a person typing a URL expects; the shell then replaces it with the
 * canonical spelling.
 */
export function parseDashboardPath(pathname: string): DashboardRoute {
  if (pathname === "/") {
    return { kind: "overview" };
  }
  const segments = pathname.split("/");
  if (segments[0] !== "") {
    return { kind: "not-found" };
  }
  const meaningful = segments.at(-1) === "" ? segments.slice(1, -1) : segments.slice(1);
  const first = meaningful[0] === undefined ? undefined : decodeSegment(meaningful[0]);
  if (first === "settings") {
    return parseSettingsPath(meaningful.slice(1));
  }
  if (first === "account") {
    return parseAccountPath(meaningful.slice(1));
  }
  if (first === undefined || platformPages.has(first) || hostNamespaces.has(first)) {
    return { kind: "not-found" };
  }
  const rest = meaningful.slice(1);
  // `/signage//` is not `/signage/`: only one trailing slash is tolerated, and an empty segment
  // anywhere beneath a module is not a route.
  if (rest.some((segment) => segment === "")) {
    return { kind: "not-found" };
  }
  const path = parseModuleRoute(rest.join("/"));
  return path === undefined ? { kind: "not-found" } : { kind: "module", moduleId: first, path };
}

/**
 * Reads what follows `/settings`. One more segment is a platform section, an earlier section's
 * address (`SETTINGS_SECTION_ALIASES`, read as the section that took it over), or, failing those, a
 * module's settings. `/settings/discover` is Discover's own page, where modules are found and
 * installed (ADR 0064); `/settings/discover/browse`, its earlier spelling, reads as the same page and
 * the shell respells it in place, so there is one address for it rather than two, and
 * `/settings/discover/updates` likewise as Installed (ADR 0127). Anything deeper is
 * reserved for later Settings pages and is `not-found` until they exist, rather than silently showing
 * their parent.
 */
function parseSettingsPath(rest: readonly string[]): DashboardRoute {
  if (rest.length === 0) {
    return { kind: "settings" };
  }
  const name = rest[0] === undefined ? undefined : decodeSegment(rest[0]);
  if (name === undefined) {
    return { kind: "not-found" };
  }
  if (name === "access" && rest.length > 1) {
    return parseAccessPath(rest.slice(1));
  }
  if (name === "accounts" && rest.length > 1) {
    return parseAccountReference(rest.slice(1), "account-details");
  }
  if (name === "devices" && rest.length > 1) {
    const device = rest[1] === undefined ? undefined : decodeSegment(rest[1]);
    return rest.length === 2 && device !== undefined && SERVER_ID.test(device)
      ? { deviceId: device, kind: "device" }
      : { kind: "not-found" };
  }
  if (name === "discover") {
    if (rest.length === 1) {
      return { kind: "discover", view: "browse" };
    }
    const view = rest[1] === undefined ? undefined : decodeSegment(rest[1]);
    if (rest.length !== 2 || view === undefined) {
      return { kind: "not-found" };
    }
    if (view === DISCOVER_BROWSE_ALIAS) {
      return { kind: "discover", view: "browse" };
    }
    if (view === DISCOVER_UPDATES_ALIAS) {
      return { kind: "discover", view: "installed" };
    }
    return isDiscoverChildView(view) ? { kind: "discover", view } : { kind: "not-found" };
  }
  if (rest.length !== 1) {
    return { kind: "not-found" };
  }
  if (isSettingsPageSection(name)) {
    return { kind: "settings-section", section: name };
  }
  const moved = Object.hasOwn(SETTINGS_SECTION_ALIASES, name)
    ? SETTINGS_SECTION_ALIASES[name]
    : undefined;
  if (moved !== undefined) {
    return { kind: "settings-section", section: moved };
  }
  // A platform name this build has no page for yet: never a module's settings (ADR 0097 §15).
  return settingsSectionNames.has(name)
    ? { kind: "not-found" }
    : { kind: "module-settings", moduleId: name };
}

/** An id the server chose: a lowercase UUID, which a role and a device each have. */
const SERVER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The segment that opens the encoded namespace beneath an Account page's prefix (ADR 0100 §8).
 * Not plain, so no plain identifier, and no later sub-page of one, can be spelled the same. */
export const ENCODED_ACCOUNT_SEGMENT = "~";

/**
 * The Account a page's path names (ADR 0100 §8), read from its **raw** segments, as the address bar
 * holds them: never decoded first, so `%7E` is not `~`, and `%61` is not `a`.
 *
 * - one plain segment (`[A-Za-z0-9_-]{1,128}`) is that identifier, as itself;
 * - `~` and then an encoded segment is the identifier it decodes to, strictly; one that isn't valid
 *   opens nothing and says so;
 * - any other single segment is an older link: it opens nothing. It may still name an identifier,
 *   by one percent-decoding and the contract, which its page shows and offers to open by choice.
 *
 * A browser has already split off `?` and `#`, and resolved dot segments and backslashes, before
 * the shell reads the path, so an older link to `a?b` or `a#b` reads as `a` with a query or a
 * fragment, and one to `a/b` or `a\b` as two segments, which is no Account page.
 */
function parseAccountReference(
  segments: readonly string[],
  page: "account-details" | "access-account",
): DashboardRoute {
  const [first, second] = segments;
  // An empty segment (`/settings/accounts//`) is no link at all.
  if (segments.some((segment) => segment === "")) {
    return { kind: "not-found" };
  }
  if (segments.length === 1 && first !== undefined) {
    if (isPlainEkklesiaUserId(first)) {
      return { accountId: first, kind: page };
    }
    const named = decodeSegment(first);
    return named !== undefined && isEkklesiaUserId(named)
      ? { accountId: named, kind: "account-link", page, reason: "older" }
      : { kind: "account-link", page, reason: "older" };
  }
  if (segments.length === 2 && first === ENCODED_ACCOUNT_SEGMENT && second !== undefined) {
    const accountId = decodeEkklesiaUserId(second);
    return accountId === undefined
      ? { kind: "account-link", page, reason: "invalid" }
      : { accountId, kind: page };
  }
  return { kind: "not-found" };
}

/**
 * An Account page's path segment(s) for an identifier (ADR 0100 §8): itself when plain,
 * `~/<encoded>` otherwise, the one URL each identifier has. Throws for a value that isn't an Account
 * identifier, so no link is ever built to another Account; every identifier the shell holds was
 * checked by the contract when it was read.
 */
export function accountPathSegment(accountId: string): string {
  const reference = ekklesiaUserIdReference(accountId);
  return reference.form === "plain"
    ? reference.value
    : `${ENCODED_ACCOUNT_SEGMENT}/${reference.value}`;
}

/**
 * Reads what follows `/settings/access/` (ADR 0097 design §2.1): an Account's access, Roles, a new
 * role, one role, Permission review, or one permission waiting for review. Everything else is
 * `not-found`, never a permission denial (design §2.5).
 *
 * **A review item's segment is matched as it is,** never percent-decoded: every permission id is
 * the same text encoded or not (`namespaced-identifier.ts`), so a segment that needs decoding names
 * no permission, and one permission has exactly one address.
 */
function parseAccessPath(rest: readonly string[]): DashboardRoute {
  const first = rest[0] === undefined ? undefined : decodeSegment(rest[0]);
  if (first === "accounts" && rest.length > 1) {
    return parseAccountReference(rest.slice(1), "access-account");
  }
  if (first === "roles") {
    if (rest.length === 1) {
      return { kind: "access-roles" };
    }
    const role = rest[1] === undefined ? undefined : decodeSegment(rest[1]);
    if (rest.length !== 2 || role === undefined) {
      return { kind: "not-found" };
    }
    if (role === "new") {
      return { kind: "access-role-new" };
    }
    return SERVER_ID.test(role) ? { kind: "access-role", roleId: role } : { kind: "not-found" };
  }
  if (first === "review") {
    if (rest.length === 1) {
      return { kind: "access-review" };
    }
    const permission = rest[1];
    return rest.length === 2 && isPermissionId(permission)
      ? { kind: "access-review-item", permissionId: permission }
      : { kind: "not-found" };
  }
  return { kind: "not-found" };
}

/** Reads what follows `/account`: the account page itself, or one of its personal settings pages.
 * Anything else is `not-found` until it exists. */
function parseAccountPath(rest: readonly string[]): DashboardRoute {
  if (rest.length === 0) {
    return { kind: "account" };
  }
  const name = rest[0] === undefined ? undefined : decodeSegment(rest[0]);
  return rest.length === 1 && name !== undefined && isAccountSection(name)
    ? { kind: "account-section", section: name }
    : { kind: "not-found" };
}

/** The one canonical spelling of a route. A module id is percent-encoded, so no id can escape its
 * own path segment. */
export function dashboardPath(route: DashboardDestination): string {
  switch (route.kind) {
    case "overview":
      return "/";
    case "module":
      return route.path === ""
        ? `/${encodeURIComponent(route.moduleId)}`
        : `/${encodeURIComponent(route.moduleId)}/${route.path}`;
    case "settings":
      return "/settings";
    case "settings-section":
      return `/settings/${route.section}`;
    case "discover":
      return route.view === "browse" ? "/settings/discover" : `/settings/discover/${route.view}`;
    case "module-settings":
      return `/settings/${encodeURIComponent(route.moduleId)}`;
    case "device":
      return `/settings/devices/${route.deviceId}`;
    case "account":
      return "/account";
    case "account-section":
      return `/account/${route.section}`;
    case "account-details":
      return `/settings/accounts/${accountPathSegment(route.accountId)}`;
    case "access-account":
      return `/settings/access/accounts/${accountPathSegment(route.accountId)}`;
    case "access-roles":
      return "/settings/access/roles";
    case "access-role-new":
      return "/settings/access/roles/new";
    case "access-role":
      return `/settings/access/roles/${route.roleId}`;
    case "access-review":
      return "/settings/access/review";
    case "access-review-item":
      return `/settings/access/review/${reviewItemSegment(route.permissionId)}`;
  }
}

/** A review item's path segment: the permission id itself. Throws for anything else, so no link is
 * ever built to another page; every id the shell holds was checked when it was read. */
function reviewItemSegment(permissionId: string): string {
  if (!isPermissionId(permissionId)) {
    throw new TypeError("A review item's address needs a permission id.");
  }
  return permissionId;
}

/** Which page a route is, as a key: its canonical address, so a respelling of one page is the same
 * page; a place that has no address is keyed by what it holds, unambiguously, so two older links
 * naming lookalike Accounts are two pages. */
export function dashboardRouteKey(route: DashboardRoute): string {
  if (route.kind === "account-link") {
    return JSON.stringify(["account-link", route.page, route.reason, route.accountId ?? null]);
  }
  return route.kind === "not-found" ? "not-found" : dashboardPath(route);
}

/** The query parameters the access pages read (ADR 0097 design §2.1): non-personal filters only.
 * Never an email, a name, or a search text. */
export const ACCESS_TAB_PARAMETER = "tab";
export const ARCHIVED_PARAMETER = "archived";
export const ACCOUNT_STATUS_PARAMETER = "status";

/** Accounts' status filter (design §3.2). "All" is no parameter. */
export type AccountStatusChoice = "active" | "deactivated";

/**
 * Accounts' status filter, from `?status=active|deactivated`. Anything else (another value, the
 * parameter twice, an unreadable query) is no filter: All, never a guess, and never sent to the API.
 */
export function accountStatusFromSearch(search: string): AccountStatusChoice | undefined {
  try {
    const values = new URLSearchParams(search).getAll(ACCOUNT_STATUS_PARAMETER);
    const [status] = values;
    return values.length === 1 && (status === "active" || status === "deactivated")
      ? status
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The query an Account's details carry so Back returns to the same filtered directory (design
 * §2.4): the typed status filter and nothing else, so a search text can never follow it.
 */
export function accountStatusSearch(status: AccountStatusChoice | undefined): string {
  return status === undefined ? "" : `?${ACCOUNT_STATUS_PARAMETER}=${status}`;
}

/** The Accounts directory's own address for a status filter. */
export function accountsPath(status: AccountStatusChoice | undefined): string {
  const path = dashboardPath({ kind: "settings-section", section: "accounts" });
  return status === undefined ? path : `${path}?${ACCOUNT_STATUS_PARAMETER}=${status}`;
}

/** An Account's access tab, from `?tab=`. */
export type AccessTab = "roles" | "direct" | "effective";

export function accessTabFromSearch(search: string): AccessTab | undefined {
  try {
    const tab = new URLSearchParams(search).get(ACCESS_TAB_PARAMETER);
    return tab === "roles" || tab === "direct" || tab === "effective" ? tab : undefined;
  } catch {
    return undefined;
  }
}

/** Roles' "Show archived", from `?archived=1`. */
export function showArchivedFromSearch(search: string): boolean {
  try {
    return new URLSearchParams(search).get(ARCHIVED_PARAMETER) === "1";
  } catch {
    return false;
  }
}

/**
 * The one carrier for "where to come back to" (ADR 0063): a `return` query parameter on the page
 * that was opened, holding the Dashboard address of the page that opened it —
 * `/settings/signage?return=%2Fsignage%2Ftimelines`. A query rather than history state, so it
 * survives a refresh and a link opened in a new tab; it is only ever read through
 * `parseReturnTarget`, so nothing but a real same-origin Dashboard page is ever used from it.
 */
export const RETURN_TARGET_PARAMETER = "return";

/** `destination`'s address, carrying `returnTo` as the place to come back to. */
export function dashboardPathReturningTo(
  destination: DashboardDestination,
  returnTo: DashboardDestination,
): string {
  const query = new URLSearchParams({ [RETURN_TARGET_PARAMETER]: dashboardPath(returnTo) });
  return `${dashboardPath(destination)}?${query.toString()}`;
}

/** The raw, unvalidated return target in a query string, for `parseReturnTarget` to judge. */
export function returnTargetFromSearch(search: string): string | undefined {
  try {
    return new URLSearchParams(search).get(RETURN_TARGET_PARAMETER) ?? undefined;
  } catch {
    return undefined;
  }
}
