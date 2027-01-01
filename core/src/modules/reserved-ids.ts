import { CORE_OBJECT_PREFIX } from "../database/privileges.js";

/**
 * Names the platform owns, which therefore can never be a module id (ADR 0057, ADR 0061, ADR 0065).
 *
 * A module id is a **stable URL identifier**. Every module with a Dashboard UI is addressed at
 * `/<module-id>`, every module with settings at `/settings/<module-id>`, and every module with a
 * display at `/display/<module-id>`, beside the platform's own pages in the same three namespaces. A module called `settings` would collide with the
 * Dashboard's Settings, and one called `discover` with Settings → Discover. This is the complete set
 * the platform serves today, not a guess at what it might want later.
 */

/**
 * Top-level namespaces (`/<name>`):
 *
 * - `api` — the API: identity, principal, health, Core resources, module routes, module UI artifacts,
 *   display descriptors, and realtime (`/api/…`);
 * - `assets` — the Dashboard's and display host's scripts (`/assets/…`);
 * - `display` — the display host's pages and service worker (`/display/…`);
 * - `settings` and `account` — the Dashboard's own Settings and account areas.
 */
export const RESERVED_TOP_LEVEL_NAMES = Object.freeze([
  "account",
  "api",
  "assets",
  "display",
  "settings",
] as const);

/**
 * The platform's own Settings sections (`/settings/<name>`): Branding, Email (how the installation
 * sends email, ADR 0107), Accounts and Roles & Access (ADR 0097 §1), Devices (ADR 0138 §1),
 * Navigation (how modules are organized in the Dashboard, ADR 0067), Discover (finding, installing,
 * and managing modules), and System; and the two earlier sections whose addresses open the one that
 * took them over, `general` (Branding, ADR 0129) and `displays` (Devices), so they stay reserved: no
 * module takes a link people already have. Every other `/settings/<name>` is a module's settings. Discover's own pages live beneath it (`/settings/discover/…`), so they cannot
 * collide with a module and need no reservation of their own.
 *
 * `accounts` and `access` were reserved by task 19a, before their pages ship: an installation with a
 * module of either id refuses it at startup from that release on (ADR 0097 §1). `email` was reserved
 * with its page, by ADR 0107 (D1), with the same consequence, and `devices` with its page too.
 */
export const RESERVED_SETTINGS_NAMES = Object.freeze([
  "access",
  "accounts",
  "branding",
  "devices",
  "discover",
  "displays",
  "email",
  "general",
  "navigation",
  "system",
] as const);

/**
 * The display host's own pages (`/display/<name>`): `setup`, where a new screen starts pairing as a
 * platform display before any module is chosen for it (ADR 0065). Every other `/display/<name>` is a
 * module's display.
 */
export const RESERVED_DISPLAY_HOST_NAMES = Object.freeze(["setup"] as const);

/**
 * Every reserved name, sorted. `apps/api` holds this list to the routes it actually registers and to
 * the pages and Settings sections the shell interprets, so a new platform route or Settings section
 * cannot be added without reserving it here. Reserving a name is a breaking change for any
 * installation with a module of that id, so the set grows only deliberately.
 */
export const RESERVED_MODULE_IDS = Object.freeze(
  [...RESERVED_TOP_LEVEL_NAMES, ...RESERVED_SETTINGS_NAMES, ...RESERVED_DISPLAY_HOST_NAMES].sort(),
);

const reserved: ReadonlySet<string> = new Set(RESERVED_MODULE_IDS);

export function isReservedModuleId(moduleId: string): boolean {
  return reserved.has(moduleId);
}

/**
 * Whether a module id's table prefix overlaps Core's database namespace (#213).
 *
 * A module's tables are named `<id with - as _>_<name>` (`moduleTablePrefix`). Core's own objects
 * all begin `ekklesia_core_`, and Core treats that namespace as its own: privileges are granted by
 * prefix, and Doctor reports any object in it that Core does not ship (ADR 0084). So an id is refused
 * when its prefix would contain Core's objects (`ekklesia`, prefix `ekklesia_`) or sit inside Core's
 * namespace (`ekklesia-core`, and any `ekklesia-core-…`). An id that only begins with the same
 * letters, such as `ekklesia-calendar`, overlaps nothing and is accepted.
 *
 * Kept apart from `RESERVED_MODULE_IDS`, which is exactly the set of names the platform serves as
 * URLs.
 */
export function claimsCoreDatabaseNamespace(moduleId: string): boolean {
  const prefix = `${moduleId.replaceAll("-", "_")}_`;
  return CORE_OBJECT_PREFIX.startsWith(prefix) || prefix.startsWith(CORE_OBJECT_PREFIX);
}
