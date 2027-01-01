import type { EkklesiaPrincipal, PermissionId } from "@ekklesia/contracts";
import {
  type AuthorizationPlatformOwnerPort,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  CORE_DASHBOARD_NAVIGATION_MANAGE,
  CORE_DEVICES_MANAGE,
  CORE_MODULES_CONFIGURATION_MANAGE,
  CORE_MODULES_LIFECYCLE_MANAGE,
  CORE_MODULES_UI_READ,
  type DelegationAuthority,
} from "@ekklesia/core/authorization";
import type { ModuleLifecycleSnapshot, ModuleRequests } from "@ekklesia/core/modules";
import type { PlatformUpdateRequests } from "@ekklesia/core/platform-update";
import { SETTINGS_SECTION_NAMES, type SettingsSectionName } from "@ekklesia/shell/dashboard-routes";
import { Hono } from "hono";
import {
  ACCOUNT_DIRECTORY_AUTHORITY,
  type AccountDirectoryAuthority,
  admitsAccountDirectory,
} from "./account-directory-gate.js";
import {
  type AuthorizationMiddlewareOptions,
  getAuthorizedPrincipal,
  requirePermission,
} from "./authorization-middleware.js";
import { countModuleUpdates } from "./module-installer-routes.js";

export const DASHBOARD_SETTINGS_PATH = "/api/v1/dashboard/settings";

/** One module's settings destination: its id (the `/settings/<module-id>` segment), its display
 * name, and whether it is running. A disabled or blocked module is listed so its address can say it
 * is unavailable, and flagged so the Dashboard never offers it in navigation. */
export interface DashboardSettingsModuleView {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
}

/**
 * The Roles & Access views this viewer may use (ADR 0097 §9), each decided by **the same check as its
 * route**, management reach included:
 * - `findAccount`: the exact-email lookup's admission (`roles.assign` or `grants.manage` reach, or
 *   `core.authorization.access.inspect`; the owner's bypass is both);
 * - `roles`: the role reader (`roles.manage`, or `roles.assign` reach);
 * - `editRoles` and `review`: `roles.manage`;
 * - `assignRoles`: `roles.assign` reach;
 * - `manageGrants`: `grants.manage` reach;
 * - `inspect`: `core.authorization.access.inspect`.
 */
export interface DashboardSettingsAccessView {
  readonly findAccount: boolean;
  readonly roles: boolean;
  readonly editRoles: boolean;
  readonly assignRoles: boolean;
  readonly manageGrants: boolean;
  readonly inspect: boolean;
  readonly review: boolean;
}

export interface DashboardSettingsResponse {
  /** The platform sections this viewer may see, in navigation order. Authorization only: the
   * Dashboard shows a section only once its page has shipped (ADR 0097 §15). */
  readonly sections: readonly SettingsSectionName[];
  /** Modules whose settings this viewer may see, by name. */
  readonly modules: readonly DashboardSettingsModuleView[];
  /** The Roles & Access views this viewer may use. */
  readonly access: DashboardSettingsAccessView;
  /** How many installed modules have an update this viewer may install: the platform owner's alone
   * (ADR 0143). */
  readonly updates: number;
  /** Whether a newer version of the platform is ready for this viewer to install, and not planned yet: the
   * platform owner's alone, too (ADR 0152). */
  readonly systemUpdate: boolean;
}

/**
 * Who may see each platform section (ADR 0061).
 *
 * A section whose administration already has a Core permission uses it, so it is delegable today.
 * Branding (which holds the church's name since General joined it, ADR 0129) and System have no
 * permission yet — nothing in them exists to authorize — so they are shown only to the **platform
 * owner**, the one principal who already holds every permission; each gains its own delegable
 * permission in the work that builds it. Email is the
 * owner's by decision, not for want of a permission (ADR 0107 §1): every mail route is behind the
 * platform-owner gate (`platform-owner-gate.ts`), so the section is shown to exactly the people
 * those routes admit.
 */
/** Accounts and Roles & Access are decided by their own routes' checks (above), not here. */
const SECTION_ACCESS: Readonly<
  Record<Exclude<SettingsSectionName, "accounts" | "access">, PermissionId | "platform-owner">
> = Object.freeze({
  branding: "platform-owner",
  // Pairing, naming, moving and removing devices, and the rooms they are in (ADR 0138).
  devices: CORE_DEVICES_MANAGE,
  // Finding, installing, turning on and off, and updating modules: deciding which modules run.
  discover: CORE_MODULES_LIFECYCLE_MANAGE,
  email: "platform-owner",
  // How modules are organized in everyone's Dashboard (ADR 0067): the permission ADR 0027
  // created for exactly that, never a module's.
  navigation: CORE_DASHBOARD_NAVIGATION_MANAGE,
  system: "platform-owner",
});

export interface CreateDashboardSettingsRoutesOptions extends AuthorizationMiddlewareOptions {
  /** The boot snapshot: every module this process discovered, and which it started. A module's
   * settings exist when its manifest declares configuration (ADR 0029). */
  readonly snapshot: ModuleLifecycleSnapshot;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  /** What the server found of modules' releases (ADR 0143), where it can install any. */
  readonly moduleRequests?: Pick<ModuleRequests, "findings" | "listens">;
  /** What the server found of the platform's own releases (ADR 0152), where it can install one. */
  readonly platformUpdateRequests?: Pick<PlatformUpdateRequests, "state">;
  /** Management reach (ADR 0095 §5), for the Roles & Access views. */
  readonly delegation: Pick<DelegationAuthority, "reach">;
  /** The directory's authority: {@link ACCOUNT_DIRECTORY_AUTHORITY} unless a test swaps it. */
  readonly directoryAuthority?: AccountDirectoryAuthority;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The Dashboard's Settings navigation, evaluated for the viewer.
 *
 * Like the module permission hints in the navigation (ADR 0026), these are **presentation hints,
 * not authority**: they decide which Settings destinations the Dashboard offers, so nobody is shown
 * administration they cannot carry out (DESIGN.md §9.2). Every route behind a section keeps its own
 * enforcement, unchanged. Each answer goes through Core's one evaluator — baselines, grants, expiry,
 * and the owner bypass behave exactly as on a real request — and an evaluation failure is a `503`,
 * never an empty answer that would look like a permissions problem.
 *
 * Reading requires `core.modules.ui.read`, the same permission the navigation it sits beside
 * requires: any signed-in person may ask, and most will be told there is nothing for them.
 */
export function createDashboardSettingsRoutes(options: CreateDashboardSettingsRoutesOptions): Hono {
  const routes = new Hono();
  const requireRead = requirePermission(options, CORE_MODULES_UI_READ);
  const started = new Set(options.snapshot.startedModuleIds);
  const modulesWithSettings = options.snapshot.discoveredModules
    .filter((module) => module.manifest.configuration.length > 0)
    .map((module) => ({ id: module.manifest.id, name: module.manifest.name }))
    .sort((left, right) => compareText(left.name, right.name) || compareText(left.id, right.id));

  const countUpdates = async (): Promise<number> => {
    const requests = options.moduleRequests;
    if (requests === undefined || !(await requests.listens())) {
      return 0;
    }
    return countModuleUpdates(
      await requests.findings(),
      options.snapshot.discoveredModules.map(({ manifest }) => manifest),
    );
  };

  /** What can't be read is no reason to have no navigation. System says that it can't be. */
  const hasSystemUpdate = async (): Promise<boolean> => {
    const state = await options.platformUpdateRequests?.state().catch(() => undefined);
    return state?.state === "ready" && state.plan === null && state.running === null;
  };

  const holds = async (
    principal: EkklesiaPrincipal,
    permission: PermissionId,
  ): Promise<boolean> => {
    const declaration = options.registry.get(permission);
    if (!declaration) {
      return false;
    }
    return (
      await options.evaluator.authorize({
        baseline: declaration.baseline,
        permission,
        principal,
      })
    ).allowed;
  };

  routes.get(DASHBOARD_SETTINGS_PATH, requireRead, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
    const principal = getAuthorizedPrincipal(c);
    try {
      let owner: boolean | undefined;
      const isOwner = async (): Promise<boolean> => {
        owner ??=
          principal.kind === "authenticated" &&
          (await options.platformOwners.isActivePlatformOwner(principal.userId));
        return owner;
      };
      // Each view by its route's own check (ADR 0097 §9): reach for the management permissions,
      // the evaluator for the rest. Never a permission id alone.
      const reaches = async (permission: PermissionId) =>
        (await options.delegation.reach(principal, permission)).kind !== "none";
      const assignRoles = await reaches(CORE_AUTHORIZATION_ROLES_ASSIGN);
      const manageGrants = await reaches(CORE_AUTHORIZATION_GRANTS_MANAGE);
      const manageRoles = await holds(principal, CORE_AUTHORIZATION_ROLES_MANAGE);
      const inspect = await holds(principal, CORE_AUTHORIZATION_ACCESS_INSPECT);
      const access: DashboardSettingsAccessView = {
        assignRoles,
        editRoles: manageRoles,
        findAccount: assignRoles || manageGrants || inspect,
        inspect,
        manageGrants,
        review: manageRoles,
        roles: manageRoles || assignRoles,
      };
      const sections: SettingsSectionName[] = [];
      for (const section of SETTINGS_SECTION_NAMES) {
        let shown: boolean;
        if (section === "accounts") {
          shown = await admitsAccountDirectory(principal, {
            authority: options.directoryAuthority ?? ACCOUNT_DIRECTORY_AUTHORITY,
            evaluator: options.evaluator,
            platformOwners: options.platformOwners,
            registry: options.registry,
          });
        } else if (section === "access") {
          shown = Object.values(access).some(Boolean);
        } else {
          const required = SECTION_ACCESS[section];
          shown =
            required === "platform-owner" ? await isOwner() : await holds(principal, required);
        }
        if (shown) sections.push(section);
      }
      const modules = (await holds(principal, CORE_MODULES_CONFIGURATION_MANAGE))
        ? modulesWithSettings.map((module) => ({ ...module, available: started.has(module.id) }))
        : [];
      const updates = (await isOwner()) ? await countUpdates() : 0;
      const systemUpdate = (await isOwner()) && (await hasSystemUpdate());
      return c.json(
        { access, modules, sections, systemUpdate, updates } satisfies DashboardSettingsResponse,
        200,
      );
    } catch {
      return c.json({ code: "AUTHORIZATION_EVALUATION_FAILED" }, 503);
    }
  });

  return routes;
}
