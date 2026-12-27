import type {
  DashboardDestination,
  DiscoverChildView,
  DiscoverView,
  SettingsPageSection,
  SettingsSection,
} from "../dashboard-routes.js";
import type { DashboardSettings, DashboardSettingsModule } from "../host-protocol.js";
import type { ShellIconName } from "./shell-icons.js";
import { SHIPPED } from "./shipped-destinations.js";

/**
 * How each platform Settings section is named and described to a person (ADR 0061). One table, so
 * the navigation, the Settings landing page, and each section's own page say the same thing. Plain
 * words — never "Core", "platform module", or another implementation term (DESIGN.md §2.3).
 */
export const SETTINGS_SECTION_COPY: Readonly<
  Record<
    SettingsSection,
    { readonly label: string; readonly description: string; readonly icon: ShellIconName }
  >
> = Object.freeze({
  access: {
    description: "Roles, and who can do what.",
    icon: "settingsAccess",
    label: "Roles & Access",
  },
  accounts: {
    description: "Who can sign in.",
    icon: "settingsAccounts",
    label: "Accounts",
  },
  branding: {
    description: "Your church's name and logo.",
    icon: "settingsBranding",
    label: "Branding",
  },
  email: {
    description: "How email is sent.",
    icon: "settingsEmail",
    label: "Email",
  },
  devices: {
    description: "Screens, and the rooms they are in.",
    icon: "settingsDevices",
    label: "Devices",
  },
  navigation: {
    description: "The sidebar and its groups.",
    icon: "settingsNavigation",
    label: "Navigation",
  },
  discover: {
    description: "Find and install modules.",
    icon: "settingsDiscover",
    label: "Discover",
  },
  system: {
    description: "Version, modules, backups and certificates.",
    icon: "settingsSystem",
    label: "System",
  },
});

/**
 * Discover's views (ADR 0061, ADR 0064). "Discover" is where module lifecycle lives in the
 * navigation, and its own page — `browse` — is where modules are found and installed; inside it the
 * pages speak of modules — "Discover modules", "Installed modules", "Module updates" — because
 * Modules is the product's word for them. Only Installed and Updates are named in the navigation,
 * beneath Discover; Discover's own page is Discover's item itself.
 */
export const DISCOVER_VIEW_COPY: Readonly<
  Record<
    DiscoverView,
    {
      readonly title: string;
      readonly description: string;
      readonly notYet: string;
    }
  >
> = Object.freeze({
  browse: {
    description: "Find and install modules.",
    notYet: "Finding and installing modules will happen here.",
    title: "Discover modules",
  },
  installed: {
    description: "The modules installed for your church.",
    notYet:
      "Seeing your installed modules, turning them on or off, inspecting them, and removing them will happen here.",
    title: "Installed modules",
  },
  updates: {
    description: "Updates for your modules and for this installation.",
    notYet: "Checking for and applying module and platform updates will happen here.",
    title: "Module updates",
  },
});

/** How Discover's children are named beneath it in the navigation. */
export const DISCOVER_CHILD_LABEL: Readonly<Record<DiscoverChildView, string>> = Object.freeze({
  installed: "Installed",
  updates: "Updates",
});

/** Where a platform section's navigation item leads: its page — for Discover, Discover's own page,
 * `/settings/discover`. */
export function settingsSectionDestination(section: SettingsSection): DashboardDestination {
  return section === "discover"
    ? { kind: "discover", view: "browse" }
    : { kind: "settings-section", section };
}

/** The module settings a person can open from navigation: running modules only. A disabled
 * module's settings are not offered, though its address still says it is unavailable. */
export function navigableModuleSettings(
  settings: DashboardSettings | "unavailable",
): readonly DashboardSettingsModule[] {
  return settings === "unavailable" ? [] : settings.modules.filter((module) => module.available);
}

/** Whether Settings has anything to offer this person. With nothing, the Settings link is not
 * shown at all, so nobody is shown administration they cannot carry out (DESIGN.md §9.2). */
export function hasVisibleSettings(settings: DashboardSettings | "unavailable"): boolean {
  return (
    settings !== "unavailable" &&
    (settings.sections.length > 0 || navigableModuleSettings(settings).length > 0)
  );
}

export function isSettingsRoute(kind: string): boolean {
  return (
    kind === "settings" ||
    kind === "settings-section" ||
    kind === "discover" ||
    kind === "module-settings" ||
    kind === "device" ||
    kind === "account-details" ||
    kind === "account-link" ||
    isAccessRoute(kind)
  );
}

/** The pages beneath Roles & Access (ADR 0097 design §2.1). */
export function isAccessRoute(kind: string): boolean {
  return (
    kind === "access-account" ||
    kind === "access-roles" ||
    kind === "access-role" ||
    kind === "access-role-new" ||
    kind === "access-review" ||
    kind === "access-review-item"
  );
}

/**
 * Whether this person may open Permission review (ADR 0097 design §3.14): Roles & Access is listed,
 * the Settings response gives `access.review`, and this build has the review (`SHIPPED`). The one rule
 * for the pages, their navigation item, every link to them, and every count of what waits, so nothing
 * is asked for, shown, or linked to for anyone else. Never the viewer's own access listing: the
 * server decides, and its review routes decide again.
 */
export function opensPermissionReview(settings: DashboardSettings): boolean {
  return SHIPPED.permissionReview && settings.sections.includes("access") && settings.access.review;
}

/**
 * Whether Settings → System shows its review card (design §3.15): the viewer can open System, may
 * review permissions, and this build has the card. Whether anything waits is the review list's.
 */
export function showsSystemReviewCard(settings: DashboardSettings): boolean {
  return (
    SHIPPED.systemReviewCard &&
    settings.sections.includes("system") &&
    opensPermissionReview(settings)
  );
}

/**
 * Whether this person may open an Account's access (ADR 0097 §9, design §2.3): Roles & Access is
 * listed, and the Settings response gives at least one of its tabs. The one rule for the page itself
 * and for every link to it, so a link never leads to a page that says it isn't available.
 */
export function opensAccountAccess(settings: DashboardSettings): boolean {
  const { access } = settings;
  return (
    settings.sections.includes("access") &&
    (access.assignRoles || access.manageGrants || access.inspect)
  );
}

/** What a Settings address shows this person. */
export type SettingsPage =
  | { readonly kind: "home"; readonly settings: DashboardSettings }
  | { readonly kind: "section"; readonly section: SettingsPageSection }
  | { readonly kind: "discover"; readonly view: DiscoverView }
  | { readonly kind: "module"; readonly module: DashboardSettingsModule }
  | { readonly kind: "device"; readonly deviceId: string }
  | {
      readonly kind: "account-details";
      readonly accountId: string;
      readonly settings: DashboardSettings;
    }
  | {
      readonly kind: "access-account";
      readonly accountId: string;
      readonly settings: DashboardSettings;
    }
  /** A link to an Account page that opens nothing (ADR 0100 §8): an older link, which may name an
   * identifier to offer, or an encoded one that isn't valid. */
  | {
      readonly kind: "account-link";
      readonly page: "account-details" | "access-account";
      readonly reason: "older" | "invalid";
      readonly accountId?: string;
    }
  | { readonly kind: "access-roles"; readonly settings: DashboardSettings }
  | { readonly kind: "access-role"; readonly roleId: string; readonly settings: DashboardSettings }
  | { readonly kind: "access-role-new"; readonly settings: DashboardSettings }
  | { readonly kind: "access-review"; readonly settings: DashboardSettings }
  | {
      readonly kind: "access-review-item";
      readonly permissionId: string;
      readonly settings: DashboardSettings;
    }
  | { readonly kind: "unavailable"; readonly reason: "no-access" | "module-disabled" }
  | { readonly kind: "load-failed" }
  | { readonly kind: "not-found" };

/**
 * Decides what a Settings address shows (ADR 0061), from what the server said this person may see:
 *
 * - a section or module they may see shows its page;
 * - a disabled module's settings say it is turned off — never a silent redirect;
 * - a section they may not see, or a module they know of but may not configure (or that has no
 *   settings), says the settings aren't available, without saying which;
 * - a name that is no module they know of is not found.
 */
export function resolveSettingsPage(
  route:
    | { readonly kind: "settings" }
    | { readonly kind: "settings-section"; readonly section: SettingsPageSection }
    | { readonly kind: "discover"; readonly view: DiscoverView }
    | { readonly kind: "module-settings"; readonly moduleId: string }
    | { readonly kind: "device"; readonly deviceId: string }
    | { readonly kind: "account-details"; readonly accountId: string }
    | { readonly kind: "access-account"; readonly accountId: string }
    | {
        readonly kind: "account-link";
        readonly page: "account-details" | "access-account";
        readonly reason: "older" | "invalid";
        readonly accountId?: string;
      }
    | { readonly kind: "access-roles" }
    | { readonly kind: "access-role"; readonly roleId: string }
    | { readonly kind: "access-role-new" }
    | { readonly kind: "access-review" }
    | { readonly kind: "access-review-item"; readonly permissionId: string },
  settings: DashboardSettings | "unavailable",
  knownModuleIds: ReadonlySet<string>,
): SettingsPage {
  if (settings === "unavailable") {
    return { kind: "load-failed" };
  }
  if (route.kind === "settings") {
    return { kind: "home", settings };
  }
  if (route.kind === "discover") {
    return settings.sections.includes("discover")
      ? { kind: "discover", view: route.view }
      : { kind: "unavailable", reason: "no-access" };
  }
  if (route.kind === "settings-section") {
    return settings.sections.includes(route.section)
      ? { kind: "section", section: route.section }
      : { kind: "unavailable", reason: "no-access" };
  }
  // A device's own page, to whoever may see the devices (ADR 0138 §1).
  if (route.kind === "device") {
    return settings.sections.includes("devices")
      ? { deviceId: route.deviceId, kind: "device" }
      : { kind: "unavailable", reason: "no-access" };
  }
  // An Account's details, as the directory itself: whenever the Settings response lists Accounts
  // (design §2.3). Never an owner check here: the directory's gate is the server's, and task 21 may
  // change it with no change to the shell.
  if (route.kind === "account-details") {
    return settings.sections.includes("accounts")
      ? { accountId: route.accountId, kind: "account-details", settings }
      : { kind: "unavailable", reason: "no-access" };
  }
  // A link that opens nothing is shown only to someone who could open the page it points at, so
  // it never reveals that the page exists to anyone else. It reads nothing from the server.
  if (route.kind === "account-link") {
    const opens =
      route.page === "account-details"
        ? settings.sections.includes("accounts")
        : opensAccountAccess(settings);
    return opens
      ? {
          ...(route.accountId === undefined ? {} : { accountId: route.accountId }),
          kind: "account-link",
          page: route.page,
          reason: route.reason,
        }
      : { kind: "unavailable", reason: "no-access" };
  }
  // Roles & Access's pages, each by the Settings response's own flag (ADR 0097 §9). Never by the
  // viewer's own access listing (design §2.3): the server decides, and every route decides again.
  if (
    route.kind === "access-account" ||
    route.kind === "access-roles" ||
    route.kind === "access-role" ||
    route.kind === "access-role-new" ||
    route.kind === "access-review" ||
    route.kind === "access-review-item"
  ) {
    const { access } = settings;
    const listed = settings.sections.includes("access");
    switch (route.kind) {
      case "access-account":
        return opensAccountAccess(settings)
          ? { accountId: route.accountId, kind: "access-account", settings }
          : { kind: "unavailable", reason: "no-access" };
      case "access-roles":
        return listed && access.roles
          ? { kind: "access-roles", settings }
          : { kind: "unavailable", reason: "no-access" };
      case "access-role":
        return listed && access.roles
          ? { kind: "access-role", roleId: route.roleId, settings }
          : { kind: "unavailable", reason: "no-access" };
      case "access-role-new":
        return listed && access.editRoles
          ? { kind: "access-role-new", settings }
          : { kind: "unavailable", reason: "no-access" };
      // Permission review, by `access.review` alone (ADR 0097 §9): the calm denial otherwise, and
      // nothing is asked for.
      case "access-review":
        return opensPermissionReview(settings)
          ? { kind: "access-review", settings }
          : { kind: "unavailable", reason: "no-access" };
      case "access-review-item":
        return opensPermissionReview(settings)
          ? { kind: "access-review-item", permissionId: route.permissionId, settings }
          : { kind: "unavailable", reason: "no-access" };
    }
  }
  const module = settings.modules.find((candidate) => candidate.id === route.moduleId);
  if (module) {
    return module.available
      ? { kind: "module", module }
      : { kind: "unavailable", reason: "module-disabled" };
  }
  return knownModuleIds.has(route.moduleId)
    ? { kind: "unavailable", reason: "no-access" }
    : { kind: "not-found" };
}

/** The browser tab's name for a Settings page. */
export function settingsPageTitle(page: SettingsPage): string {
  switch (page.kind) {
    case "home":
      return "Settings";
    case "section":
      return `${SETTINGS_SECTION_COPY[page.section].label} settings`;
    case "discover":
      return DISCOVER_VIEW_COPY[page.view].title;
    case "module":
      return `${page.module.name} settings`;
    case "device":
      return "Device";
    // Generic on purpose: a tab's title reaches history and other tabs' lists, so it never holds an
    // Account's name, an address, or a role's name (design §8 P1).
    case "account-details":
      return "Account details";
    case "access-account":
      return "Account access";
    case "account-link":
      return page.reason === "older" && page.accountId !== undefined
        ? "Older link"
        : "Link not valid";
    case "access-roles":
      return "Roles";
    case "access-role":
      return "Role";
    case "access-role-new":
      return "New role";
    // Generic for an item too: a tab's title never needs the permission's name.
    case "access-review":
      return "Permission review";
    case "access-review-item":
      return "Permission waiting for review";
    case "unavailable":
      return page.reason === "module-disabled"
        ? "This module is turned off"
        : "These settings aren't available";
    case "load-failed":
      return "Settings could not be loaded";
    case "not-found":
      return "Page not found";
  }
}
