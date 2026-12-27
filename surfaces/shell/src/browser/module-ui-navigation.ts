import {
  type ModuleUiLink,
  type ModuleUiLinkClickEvent,
  type ModuleUiLocation,
  type ModuleUiNavigation,
  ModuleUiNavigationError,
  type ModuleUiSettingsLocation,
} from "@ekklesia/module-ui-sdk";
import {
  type DashboardDestination,
  dashboardPath,
  dashboardPathReturningTo,
  parseDashboardPath,
} from "../dashboard-routes.js";
import {
  type DashboardModulePage,
  moduleDestination,
  moduleRouteFor,
  resolveModuleRoute,
} from "../module-navigation.js";
import { isBrowserHandledClick } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";

export interface CreateModuleUiNavigationOptions {
  readonly moduleId: string;
  /** The module's declared primary pages; empty for a single-page module. */
  readonly pages: readonly DashboardModulePage[];
  readonly history: HostHistory;
  /** Whether this module has a Settings page this viewer may open (ADR 0061) — read each time it is
   * asked, so a Settings view that finishes loading after the module mounted is still honoured. */
  readonly hasSettings: () => boolean;
  /** Told of each address the module is about to put in place of its current one, before the address
   * bar changes. The shell uses it to tell a respelled page from a move to another one. */
  readonly onReplace?: (path: string) => void;
}

/**
 * The Dashboard's implementation of a module's navigation capability (ADR 0063).
 *
 * A narrow handle over the shell's own history, scoped to one module. It can only ever produce
 * addresses beneath `/<module-id>/` — a declared page or a route beneath one — or this module's
 * Settings page; it hands the module no history object, no router, and no way to name another
 * module or platform page. The module stays mounted as it moves between its pages: the shell keys
 * the mounted frame by module identity, not by path, and this reports each move to subscribers.
 */
export function createModuleUiNavigation(
  options: CreateModuleUiNavigationOptions,
): ModuleUiNavigation {
  const { history, moduleId, pages } = options;

  const currentPath = (): string | undefined => {
    const route = parseDashboardPath(history.pathname());
    return route.kind === "module" && route.moduleId === moduleId ? route.path : undefined;
  };

  const locate = (path: string): ModuleUiLocation =>
    Object.freeze({ page: resolveModuleRoute(pages, path)?.page?.id, path });

  // One frozen snapshot per distinct location, so `location()` is stable between moves — what a
  // React external-store read needs.
  let snapshot = locate(currentPath() ?? "");
  const refresh = (): boolean => {
    const path = currentPath();
    if (path === undefined || path === snapshot.path) {
      return false;
    }
    snapshot = locate(path);
    return true;
  };

  // One subscription to the address bar, shared by every listener the module registers, and the
  // path they were last told about — so every listener hears every move exactly once, however
  // often the module reads `location()` in between.
  const listeners = new Set<() => void>();
  let stopWatching: (() => void) | undefined;
  let notifiedPath = snapshot.path;
  const notify = (): void => {
    refresh();
    if (snapshot.path === notifiedPath) {
      return;
    }
    notifiedPath = snapshot.path;
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const routeFor = (path: unknown): string => {
    const route = moduleRouteFor(pages, path);
    if (route === "invalid") {
      throw new ModuleUiNavigationError("MODULE_NAVIGATION_PATH_INVALID");
    }
    if (route === "unknown") {
      throw new ModuleUiNavigationError("MODULE_NAVIGATION_PATH_UNKNOWN");
    }
    return dashboardPath(moduleDestination(moduleId, route.path));
  };

  const linkTo = (href: string): ModuleUiLink =>
    Object.freeze({
      href,
      onClick(event: ModuleUiLinkClickEvent) {
        if (isBrowserHandledClick(event)) {
          return;
        }
        event.preventDefault();
        history.push(href);
      },
    });

  const settingsDestination: DashboardDestination = { kind: "module-settings", moduleId };
  const settingsHref = (): string => {
    // Read the address bar now: a module with no listener of its own may have moved since.
    refresh();
    return dashboardPathReturningTo(
      settingsDestination,
      moduleDestination(moduleId, snapshot.path),
    );
  };
  const settings: ModuleUiSettingsLocation = Object.freeze({
    link: () => linkTo(settingsHref()),
    open: () => history.push(settingsHref()),
  });

  return Object.freeze({
    link: (path: string) => linkTo(routeFor(path)),
    location: () => {
      refresh();
      return snapshot;
    },
    navigate(path: string, navigateOptions?: { readonly replace?: boolean }) {
      const href = routeFor(path);
      if (navigateOptions?.replace === true) {
        options.onReplace?.(href);
        history.replace(href);
      } else {
        history.push(href);
      }
    },
    get settings() {
      return options.hasSettings() ? settings : undefined;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        stopWatching = history.subscribe(notify);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stopWatching?.();
          stopWatching = undefined;
        }
      };
    },
  });
}
