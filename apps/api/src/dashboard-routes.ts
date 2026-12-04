import { moduleManifestNavigation } from "@ekklesia/contracts";
import {
  CORE_DASHBOARD_NAVIGATION_MANAGE,
  CORE_MODULES_UI_READ,
} from "@ekklesia/core/authorization";
import {
  DASHBOARD_SORT_ORDER_MAX,
  DASHBOARD_SORT_ORDER_MIN,
  type DashboardGroupRecord,
  type DashboardLayoutInput,
  type DashboardStore,
  DashboardStoreError,
  isDashboardGroupIcon,
  isValidDashboardIdentifier,
  isValidDashboardLayout,
  normalizeDashboardGroupLabel,
  resolveDashboardNavigation,
} from "@ekklesia/core/dashboard";
import type { ModuleLifecycleSnapshot, ModuleUiPublicationRegistry } from "@ekklesia/core/modules";
import { Hono } from "hono";
import type { Context } from "hono";
import {
  type AuthorizationMiddlewareOptions,
  getAuthorizedPrincipal,
  requirePermission,
  requireTrustedOrigin,
} from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import {
  describeMountableModules,
  type HostModuleUiDescriptor,
  type MountableModuleDescription,
} from "./module-ui-inventory.js";

export const DASHBOARD_NAVIGATION_PATH = "/api/v1/dashboard/navigation";
const DASHBOARD_GROUPS_PATH = `${DASHBOARD_NAVIGATION_PATH}/groups`;
const DASHBOARD_PLACEMENTS_PATH = `${DASHBOARD_NAVIGATION_PATH}/placements`;
export const DASHBOARD_NAVIGATION_LAYOUT_PATH = `${DASHBOARD_NAVIGATION_PATH}/layout`;

/**
 * One module as the Dashboard presents it: the module's display name, plus the generic mount
 * descriptor unchanged.
 *
 * The descriptor is **embedded rather than flattened**, and that is the layering made visible.
 * `module` is exactly `HostModuleUiDescriptor` — the host-neutral answer to "what is mountable and
 * how" (ADR 0026) — and `name` is the Dashboard's presentation concern layered on top. A standalone
 * host consumes the inner object and never learns that Ekklesia has folders; Ekklesia's shell
 * consumes the outer one. Neither contract is warped to serve the other, and there is one
 * construction of the descriptor rather than two that could drift.
 */
export interface DashboardNavigationModuleView {
  readonly name: string;
  readonly module: HostModuleUiDescriptor;
  /**
   * What the module declares about its own pages (manifest v9, ADR 0063): the Lucide icon the
   * Dashboard draws it with (`null` for the generic one), what its landing view is called in its own
   * navigation (always resolved: the module's `landingLabel`, or else its own display name, ADR
   * 0069) and the optional icon beside it (`null` for none), and its primary pages, in declared
   * order, each with its optional icon (`null` for none) — empty for a single-page module, which
   * every manifest v8 module is. The module's identity, never its placement: where it sits in the sidebar stays
   * the administrator's (ADR 0027, ADR 0067).
   */
  readonly navigation: {
    readonly icon: string | null;
    readonly landingLabel: string;
    readonly landingIcon: string | null;
    readonly pages: readonly {
      readonly id: string;
      readonly label: string;
      readonly icon: string | null;
      readonly path: string;
    }[];
  };
}

export interface DashboardNavigationGroupView {
  /** The stable key, unchanged by a rename. Addresses the group in the mutation API; never displayed. */
  readonly id: string;
  readonly label: string;
  /** A platform icon name, or `null` for the generic folder (ADR 0067). */
  readonly icon: string | null;
  readonly order: number;
  readonly modules: readonly DashboardNavigationModuleView[];
}

export interface DashboardNavigationResponse {
  /** Only groups with at least one module listed here: a group with nothing this person can open is
   * not part of their navigation (ADR 0067). */
  readonly groups: readonly DashboardNavigationGroupView[];
  /** Modules an administrator placed outside every group, and modules never configured at all — a
   * newly installed module most importantly. Never empty merely because nothing has been arranged. */
  readonly ungrouped: readonly DashboardNavigationModuleView[];
}

/**
 * One installed module with a Dashboard UI, as the navigation editor shows it (ADR 0067). Every
 * field is resolved here from the installed module itself — never from anything a client sent — and
 * nothing in it is a mount descriptor: the editor arranges modules, it never opens one.
 */
export interface DashboardLayoutModuleView {
  readonly id: string;
  readonly name: string;
  readonly icon: string | null;
  /** The module's own pages' labels, in its declared order. They travel with it wherever it goes. */
  readonly pages: readonly string[];
  /** Whether it is running. A turned-off or blocked module keeps its place, so it is shown. */
  readonly state: "running" | "disabled" | "blocked";
}

export interface DashboardLayoutGroupView {
  readonly id: string;
  readonly label: string;
  readonly icon: string | null;
  readonly modules: readonly DashboardLayoutModuleView[];
}

/** The arrangement an administrator edits: every group, empty or not, and every installed module
 * with a Dashboard UI exactly once. */
export interface DashboardLayoutResponse {
  readonly groups: readonly DashboardLayoutGroupView[];
  readonly ungrouped: readonly DashboardLayoutModuleView[];
}

export interface CreateDashboardRoutesOptions extends AuthorizationMiddlewareOptions {
  /** The same publication registry the artifact route and the generic inventory serve from: the one
   * accepted, mountable module set. Navigation never rescans, never reads a manifest, and never
   * discovers anything of its own. */
  readonly moduleUi: ModuleUiPublicationRegistry;
  /** The boot snapshot: every module this process discovered, running or not. The navigation editor
   * arranges every installed module with a Dashboard UI, including one that is turned off, so its
   * place is kept for when it is turned back on. */
  readonly snapshot: ModuleLifecycleSnapshot;
  readonly store: DashboardStore;
  readonly trustedOrigins: ReadonlySet<string>;
}

function sanitizedFailure(c: Context, status: 400 | 404 | 409 | 503, code: string): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ code }, status);
}

/** Maps the store's own sanitized codes onto HTTP without inventing a second vocabulary. A
 * validation failure the route already rejects can still arrive here from a concurrent change, so
 * both paths are handled rather than assumed unreachable. */
function storeFailure(c: Context, error: unknown): Response {
  if (error instanceof DashboardStoreError) {
    if (error.code === "DASHBOARD_GROUP_NOT_FOUND") {
      return sanitizedFailure(c, 404, error.code);
    }
    if (
      error.code === "DASHBOARD_GROUP_LABEL_TAKEN" ||
      error.code === "DASHBOARD_GROUP_LIMIT_REACHED" ||
      error.code === "DASHBOARD_LAYOUT_STALE"
    ) {
      return sanitizedFailure(c, 409, error.code);
    }
    if (error.code === "DASHBOARD_READ_FAILED" || error.code === "DASHBOARD_WRITE_FAILED") {
      return sanitizedFailure(c, 503, error.code);
    }
    return sanitizedFailure(c, 400, "INVALID_REQUEST");
  }
  return sanitizedFailure(c, 503, "DASHBOARD_WRITE_FAILED");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => keys.has(key));
}

function parsedSortOrder(value: unknown): number | undefined {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < DASHBOARD_SORT_ORDER_MIN ||
    value > DASHBOARD_SORT_ORDER_MAX
  ) {
    return undefined;
  }
  return value;
}

/** An icon in a body: a platform icon name, or `null` for the generic folder. `undefined` means the
 * value is not acceptable — anything else, including an arbitrary string or a component. */
function parsedIcon(value: unknown): string | null | undefined {
  return value === null ? null : isDashboardGroupIcon(value) ? value : undefined;
}

const GROUP_BODY_KEYS = new Set(["label", "order", "icon"]);
const NEW_GROUP_BODY_KEYS = new Set(["label", "icon"]);
const PLACEMENT_BODY_KEYS = new Set(["groupId", "order"]);
const LAYOUT_BODY_KEYS = new Set(["groups", "ungrouped"]);
const LAYOUT_GROUP_KEYS = new Set(["id", "modules"]);

/**
 * Structured, closed validation — never a free-form configuration blob. Any key beyond the declared
 * ones makes the whole body invalid rather than being silently dropped, so a caller cannot smuggle a
 * field a future version might interpret, and a typo fails loudly instead of quietly doing nothing.
 */
function parseGroupBody(
  raw: unknown,
): { label: string; order: number; icon?: string | null } | undefined {
  if (!isRecord(raw) || !hasOnlyKeys(raw, GROUP_BODY_KEYS)) {
    return undefined;
  }
  const order = parsedSortOrder(raw.order);
  const label = normalizeDashboardGroupLabel(raw.label);
  const icon = "icon" in raw ? parsedIcon(raw.icon) : null;
  if (label === undefined || order === undefined || icon === undefined) {
    return undefined;
  }
  return "icon" in raw ? { icon, label, order } : { label, order };
}

function parseNewGroupBody(raw: unknown): { label: string; icon: string | null } | undefined {
  if (!isRecord(raw) || !hasOnlyKeys(raw, NEW_GROUP_BODY_KEYS)) {
    return undefined;
  }
  const label = normalizeDashboardGroupLabel(raw.label);
  const icon = "icon" in raw ? parsedIcon(raw.icon) : null;
  return label === undefined || icon === undefined ? undefined : { icon, label };
}

/** A change to a group: its name, its icon, or both — at least one. */
function parseGroupChangeBody(raw: unknown): { label?: string; icon?: string | null } | undefined {
  if (!isRecord(raw) || !hasOnlyKeys(raw, NEW_GROUP_BODY_KEYS) || Object.keys(raw).length === 0) {
    return undefined;
  }
  const label = "label" in raw ? normalizeDashboardGroupLabel(raw.label) : undefined;
  const icon = "icon" in raw ? parsedIcon(raw.icon) : undefined;
  if (("label" in raw && label === undefined) || ("icon" in raw && icon === undefined)) {
    return undefined;
  }
  return {
    ...(label === undefined ? {} : { label }),
    ...("icon" in raw && icon !== undefined ? { icon } : {}),
  };
}

function parsePlacementBody(raw: unknown): { groupId: string | null; order: number } | undefined {
  if (!isRecord(raw) || !hasOnlyKeys(raw, PLACEMENT_BODY_KEYS)) {
    return undefined;
  }
  const order = parsedSortOrder(raw.order);
  const groupId = raw.groupId;
  if (order === undefined || (groupId !== null && !isValidDashboardIdentifier(groupId))) {
    return undefined;
  }
  return { groupId, order };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** A whole arrangement: exact keys at every level, string ids only, and the store's own layout rules
 * (valid identifiers, nothing named twice, bounded sizes) before anything else looks at it. */
function parseLayoutBody(raw: unknown): DashboardLayoutInput | undefined {
  if (!isRecord(raw) || !hasOnlyKeys(raw, LAYOUT_BODY_KEYS)) {
    return undefined;
  }
  const { groups, ungrouped } = raw;
  if (!Array.isArray(groups) || !isStringArray(ungrouped)) {
    return undefined;
  }
  const parsedGroups: { id: string; modules: string[] }[] = [];
  for (const group of groups) {
    if (
      !isRecord(group) ||
      !hasOnlyKeys(group, LAYOUT_GROUP_KEYS) ||
      typeof group.id !== "string" ||
      !isStringArray(group.modules)
    ) {
      return undefined;
    }
    parsedGroups.push({ id: group.id, modules: [...group.modules] });
  }
  const layout = { groups: parsedGroups, ungrouped: [...ungrouped] };
  return isValidDashboardLayout(layout) ? layout : undefined;
}

async function readJsonBody(c: Context): Promise<unknown> {
  try {
    return (await c.req.json()) as unknown;
  } catch {
    return undefined;
  }
}

function presentGroup(group: DashboardGroupRecord) {
  return { icon: group.icon, id: group.id, label: group.label, order: group.sortOrder };
}

/**
 * Every installed module with a Dashboard UI, as the navigation editor arranges it, resolved once
 * from the boot snapshot: its name, its own icon and pages, and whether it is running. Display-only
 * modules (ADR 0033) have no place in the Dashboard's navigation and are not listed.
 */
function layoutModules(snapshot: ModuleLifecycleSnapshot): readonly DashboardLayoutModuleView[] {
  const started = new Set(snapshot.startedModuleIds);
  const eligibility = new Map(snapshot.eligibility.map((entry) => [entry.moduleId, entry]));
  return Object.freeze(
    snapshot.discoveredModules
      .filter((module) => module.entrypoints.ui !== undefined)
      .map((module) => {
        const id = module.manifest.id;
        const navigation = moduleManifestNavigation(module.manifest);
        const boot = eligibility.get(id);
        return Object.freeze({
          icon: navigation.icon ?? null,
          id,
          name: module.manifest.name,
          pages: Object.freeze((navigation.pages ?? []).map((page) => page.label)),
          state: started.has(id)
            ? ("running" as const)
            : boot === undefined || !boot.configured.enabled
              ? ("disabled" as const)
              : ("blocked" as const),
        });
      }),
  );
}

/**
 * The Ekklesia Dashboard's navigation: how this installation presents its mountable modules, and the
 * narrow, structured API for changing that.
 *
 * ## Navigation is layered on the inventory, not merged into it
 *
 * `GET /api/v1/module-ui` (ADR 0026) answers *what may be mounted* and stays host-neutral — a
 * standalone host uses it and never learns Ekklesia has folders. This route answers *how this
 * Dashboard presents those modules*, and embeds each generic descriptor untouched inside a
 * presentation wrapper. Keeping them separate is what stops Dashboard semantics leaking into the
 * portable module-host contract.
 *
 * ## Grouping is presentation, and structurally cannot be anything else
 *
 * The resolved view is computed by `resolveDashboardNavigation`, a pure function of stored
 * configuration and the current module set. It reads no manifest, no dependency, no capability, and
 * no entrypoint, and it produces no relationship between two modules. Modules stay flat (ADR 0021,
 * ADR 0027): two modules in one group are exactly as related as two in different groups, and moving
 * one changes a single presentation row — never its artifact, its API root, its permissions, its
 * dependencies, its address, or when it starts.
 *
 * ## Reading versus organizing
 *
 * Reading the navigation requires `core.modules.ui.read`, the same permission the generic inventory
 * requires, because this response *contains* that inventory and serves the same audience: any
 * signed-in user needs it to see anything at all. Organizing requires
 * `core.dashboard.navigation.manage` (restricted) — a platform permission, never a module's — and,
 * like every other Core mutation, an exact trusted `Origin` and a bounded body before authorization
 * work begins. Reading the **editor's** view requires the same manage permission, because it lists
 * modules that are turned off, which the everyday navigation deliberately does not (ADR 0067).
 *
 * Holding the manage permission grants no module authority. Every module route remains enforced
 * against its own declared permission, and no arrangement of folders changes a single authorization
 * decision.
 */
export function createDashboardRoutes(options: CreateDashboardRoutesOptions): Hono {
  const routes = new Hono();
  const middlewareOptions: AuthorizationMiddlewareOptions = {
    evaluator: options.evaluator,
    registry: options.registry,
    runtime: options.runtime,
  };
  const requireRead = requirePermission(middlewareOptions, CORE_MODULES_UI_READ);
  const requireManage = requirePermission(middlewareOptions, CORE_DASHBOARD_NAVIGATION_MANAGE);
  const requireOrigin = requireTrustedOrigin(options.trustedOrigins);
  const mutationBodyLimit = platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES);
  const arrangeable = layoutModules(options.snapshot);
  const arrangeableIds: ReadonlySet<string> = new Set(arrangeable.map((module) => module.id));

  /** The editor's view, resolved against every installed module with a Dashboard UI. A stored
   * placement for a module that is not installed is kept and never shown. */
  const readLayout = async (): Promise<DashboardLayoutResponse> => {
    const view = resolveDashboardNavigation(await options.store.readConfiguration(), arrangeable, {
      emptyGroups: "keep",
    });
    return {
      groups: view.groups.map((group) => ({
        icon: group.icon,
        id: group.id,
        label: group.label,
        modules: group.modules,
      })),
      ungrouped: view.ungrouped,
    };
  };

  routes.get(DASHBOARD_NAVIGATION_PATH, requireRead, async (c) => {
    c.header("Cache-Control", "no-store");
    // Per-principal: the embedded descriptors carry permission hints evaluated for this caller.
    c.header("Vary", "Origin, Cookie");
    const principal = getAuthorizedPrincipal(c);
    try {
      const [configuration, descriptors] = await Promise.all([
        options.store.readConfiguration(),
        describeMountableModules(options.evaluator, principal, options.moduleUi),
      ]);
      // Only what this person's navigation lists: a group whose modules are all turned off, not
      // installed, or not mountable here is a heading with nothing under it, and is left out.
      const view = resolveDashboardNavigation(
        configuration,
        descriptors.map((entry) => ({ id: entry.descriptor.id, ...entry })),
        { emptyGroups: "omit" },
      );
      const present = (entry: MountableModuleDescription): DashboardNavigationModuleView => ({
        module: entry.descriptor,
        name: entry.name,
        navigation: {
          icon: entry.navigation.icon ?? null,
          landingLabel: entry.navigation.landingLabel ?? entry.name,
          landingIcon: entry.navigation.landingIcon ?? null,
          pages: entry.navigation.pages.map((page) => ({
            id: page.id,
            label: page.label,
            icon: page.icon ?? null,
            path: page.path,
          })),
        },
      });
      return c.json(
        {
          groups: view.groups.map((group) => ({
            icon: group.icon,
            id: group.id,
            label: group.label,
            modules: group.modules.map(present),
            order: group.order,
          })),
          ungrouped: view.ungrouped.map(present),
        } satisfies DashboardNavigationResponse,
        200,
      );
    } catch (error) {
      if (error instanceof DashboardStoreError) {
        return storeFailure(c, error);
      }
      // An authorization-evaluation outage, exactly as the generic inventory reports it: a
      // permission hint that could not be determined is never rendered as "not granted".
      return sanitizedFailure(c, 503, "AUTHORIZATION_EVALUATION_FAILED");
    }
  });

  routes.get(DASHBOARD_NAVIGATION_LAYOUT_PATH, requireManage, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
    try {
      return c.json((await readLayout()) satisfies DashboardLayoutResponse, 200);
    } catch (error) {
      return storeFailure(c, error);
    }
  });

  /**
   * One whole arrangement, sent once a move is finished — never per pointer movement. It may only
   * name installed modules with a Dashboard UI, each once, and exactly the groups that exist; it is
   * applied atomically, and the answer is the arrangement as it now stands.
   */
  routes.put(
    DASHBOARD_NAVIGATION_LAYOUT_PATH,
    requireOrigin,
    mutationBodyLimit,
    requireManage,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const layout = parseLayoutBody(await readJsonBody(c));
      if (
        !layout ||
        ![...layout.groups.flatMap((group) => group.modules), ...layout.ungrouped].every(
          (moduleId) => arrangeableIds.has(moduleId),
        )
      ) {
        return sanitizedFailure(c, 400, "INVALID_REQUEST");
      }
      try {
        await options.store.arrangeLayout(layout);
        return c.json((await readLayout()) satisfies DashboardLayoutResponse, 200);
      } catch (error) {
        return storeFailure(c, error);
      }
    },
  );

  routes.post(DASHBOARD_GROUPS_PATH, requireOrigin, mutationBodyLimit, requireManage, async (c) => {
    c.header("Cache-Control", "no-store");
    const body = parseNewGroupBody(await readJsonBody(c));
    if (!body) {
      return sanitizedFailure(c, 400, "INVALID_REQUEST");
    }
    try {
      // The id is the server's: opaque, never derived from the name, and never chosen by a client.
      return c.json(presentGroup(await options.store.createGroup(body)), 201);
    } catch (error) {
      return storeFailure(c, error);
    }
  });

  routes.patch(
    `${DASHBOARD_GROUPS_PATH}/:groupId`,
    requireOrigin,
    mutationBodyLimit,
    requireManage,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const groupId = c.req.param("groupId");
      const body = parseGroupChangeBody(await readJsonBody(c));
      if (!body || !isValidDashboardIdentifier(groupId)) {
        return sanitizedFailure(c, 400, "INVALID_REQUEST");
      }
      try {
        return c.json(presentGroup(await options.store.updateGroup(groupId, body)), 200);
      } catch (error) {
        return storeFailure(c, error);
      }
    },
  );

  routes.put(
    `${DASHBOARD_GROUPS_PATH}/:groupId`,
    requireOrigin,
    mutationBodyLimit,
    requireManage,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const groupId = c.req.param("groupId");
      const body = parseGroupBody(await readJsonBody(c));
      if (!body || !isValidDashboardIdentifier(groupId)) {
        return sanitizedFailure(c, 400, "INVALID_REQUEST");
      }
      try {
        // Idempotent by design: creating and renaming are the same operation against a
        // client-chosen, stable id, so a rename can never orphan the placements pointing at it.
        const group = await options.store.upsertGroup({
          id: groupId,
          label: body.label,
          sortOrder: body.order,
          ...("icon" in body ? { icon: body.icon } : {}),
        });
        return c.json(presentGroup(group), 200);
      } catch (error) {
        return storeFailure(c, error);
      }
    },
  );

  routes.delete(`${DASHBOARD_GROUPS_PATH}/:groupId`, requireOrigin, requireManage, async (c) => {
    c.header("Cache-Control", "no-store");
    const groupId = c.req.param("groupId");
    if (!isValidDashboardIdentifier(groupId)) {
      return sanitizedFailure(c, 400, "INVALID_REQUEST");
    }
    try {
      // Modules in the group become ungrouped, after those already there: no module is lost,
      // turned off, or uninstalled, and no placement is left pointing at a group that is gone.
      await options.store.deleteGroup(groupId);
      return c.body(null, 204);
    } catch (error) {
      return storeFailure(c, error);
    }
  });

  routes.put(
    `${DASHBOARD_PLACEMENTS_PATH}/:moduleId`,
    requireOrigin,
    mutationBodyLimit,
    requireManage,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const moduleId = c.req.param("moduleId");
      const body = parsePlacementBody(await readJsonBody(c));
      if (!body || !isValidDashboardIdentifier(moduleId)) {
        return sanitizedFailure(c, 400, "INVALID_REQUEST");
      }
      try {
        // A placement may be stored for a module that is not installed: that is how uninstalling
        // and reinstalling preserves an arrangement. Nothing renders it until the module is back.
        const placement = await options.store.setPlacement({
          groupId: body.groupId,
          moduleId,
          sortOrder: body.order,
        });
        return c.json(
          {
            groupId: placement.groupId,
            moduleId: placement.moduleId,
            order: placement.sortOrder,
          },
          200,
        );
      } catch (error) {
        return storeFailure(c, error);
      }
    },
  );

  return routes;
}
