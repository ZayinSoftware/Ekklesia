import {
  type EkklesiaPrincipal,
  type EkklesiaUserId,
  isAuthenticatedPrincipal,
  type ModuleNavigationIcon,
  type ModuleRuntimeState,
  type ModuleSecretSource,
  moduleManifestNavigation,
} from "@ekklesia/contracts";
import { type SecurityAuditRecordInput, securityAuditContextFields } from "@ekklesia/core/audit";
import {
  type AuthorizationPlatformOwnerPort,
  CORE_MODULES_LIFECYCLE_MANAGE,
  type PermissionHolders,
  type PermissionReview,
  type ReturningHolders,
} from "@ekklesia/core/authorization";
import {
  agreedChanges,
  type DiscoveredModule,
  findingModuleId,
  isOpenModuleRequest,
  type ModuleAccess,
  type ModuleConfigurationStore,
  type ModuleFinding,
  type ModuleFindings,
  type ModuleLifecycleSnapshot,
  type ModuleLifecycleStore,
  type ModuleRequest,
  type ModuleRequestReason,
  type ModuleRequestResults,
  type ModuleRequestState,
  type ModuleRequestStatus,
  type ModuleRequestStep,
  type ModuleRequests,
  type ModuleRequestVerb,
  type ModuleStorageAvailability,
  moduleAccess,
  modulePeopleStatement,
  newModuleRequestId,
  observeModulePermissions,
  recordedModuleVersion,
  resolveModuleLifecycleView,
  reviewModulePeople,
} from "@ekklesia/core/modules";
import { type Context, Hono } from "hono";
import {
  type AuthorizationMiddlewareOptions,
  getAuthorizedPrincipal,
  requirePermission,
  requireTrustedOrigin,
} from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import { refuseCrossSite } from "./fetch-metadata.js";
import { type ModulePeopleView, modulePeopleView } from "./module-people-view.js";
import { requirePlatformOwner } from "./platform-owner-gate.js";
import { serviceAuditContext } from "./request-audit-context.js";

/**
 * Discover and Installed (ADR 0143): which modules there are and what they can do, and asking this
 * server to install one, update it, remove it, or start again with it turned on or off.
 *
 * The API does none of it. It leaves the server one fixed request (`ModuleRequests`), and reads what the
 * server found and where a request stands.
 *
 * - Reading, looking for releases again, and starting again need `core.modules.lifecycle.manage`, which
 *   turning a module on or off needs too. Everything that changes what is installed is the platform
 *   owner's alone.
 * - A request is recorded in the security audit before it is made. One that can't be recorded isn't. What
 *   became of it is recorded by `ModuleRequestResults`.
 * - One change is asked for at a time, whoever asks at the same moment.
 *
 * Only fixed states and what modules' own verified manifests say leave here: no path, log or cause.
 */

export const MODULE_INSTALLER_PATH = "/api/v1/module-installer";
const MODULE_PATH = `${MODULE_INSTALLER_PATH}/modules/:moduleId`;

/** A module by name, as a person knows it. */
export interface NamedModuleView {
  readonly id: string;
  readonly name: string;
}

export type ModuleAccessView =
  | Exclude<ModuleAccess, { readonly kind: "module" }>
  | (Extract<ModuleAccess, { readonly kind: "module" }> & { readonly name: string });

/** What the owner approves of a package: exactly this one, and what putting it in place does. */
interface ApprovedPackageView {
  readonly digest: string;
  readonly repository: string;
  readonly sha256: string;
  /** How many migrations it applies. */
  readonly migrations: number;
  /** What it knows about people, and what of it is new (ADR 0156 §8); `null` when it doesn't say. */
  readonly people: ModulePeopleView | null;
}

export interface ModuleUpdateView extends ApprovedPackageView {
  readonly version: string;
  /** What the new version can do, and which of it the installed one can't. */
  readonly access: readonly (ModuleAccessView & { readonly isNew: boolean })[];
}

interface IntroducedModuleView extends NamedModuleView {
  readonly version: string;
  readonly description?: string | undefined;
  readonly icon?: ModuleNavigationIcon;
}

export interface InstalledModuleView extends IntroducedModuleView {
  /** What someone decided: it runs, or it is turned off. */
  readonly on: boolean;
  /** What this process did with it. */
  readonly state: ModuleRuntimeState;
  /** The two disagree until the server starts again. */
  readonly restartRequired: boolean;
  /** Whether it shows on paired screens. */
  readonly screens: boolean;
  /** Whether somebody besides an owner can use it now; also when it has no permission to give. */
  readonly accessGiven: boolean;
  /** Whether some access to it waits for review. */
  readonly accessWaits: boolean;
  /** The installed modules that need it. */
  readonly neededBy: readonly NamedModuleView[];
  /** The newer version it can be updated to. */
  readonly update: ModuleUpdateView | null;
}

/** A module that isn't installed, as the last look found it. */
export type FoundModuleView = IntroducedModuleView &
  (
    | (ApprovedPackageView & {
        readonly state: "ready";
        readonly access: readonly ModuleAccessView[];
        /** Whether whoever could use it before it was removed can again once it is installed: `all` of
         * it, or not all (`part`); `none` when nobody could. */
        readonly accessReturns: ReturningHolders["returns"];
        /** Whether some access to it then waits for review. */
        readonly accessWaits: boolean;
      })
    | { readonly state: "needs-module"; readonly needs: readonly NamedModuleView[] }
    | { readonly state: "needs-platform" }
  );

export interface ModuleRequestView {
  readonly id: string;
  readonly verb: ModuleRequestVerb;
  readonly module: string | null;
  readonly state: ModuleRequestState;
  readonly step: ModuleRequestStep | null;
  readonly reason: ModuleRequestReason | null;
  readonly blockedBy: NamedModuleView | null;
  readonly at: string;
}

export interface ModuleInstallerResponse {
  /** Whether this server listens at all; if not, modules can only be turned on and off here. */
  readonly available: boolean;
  /** Whether the viewer may change what is installed. */
  readonly owner: boolean;
  readonly installed: readonly InstalledModuleView[];
  readonly found: readonly FoundModuleView[];
  /** The last look, and the last one that could ask about every module; `null` before the first. */
  readonly lookedAt: string | null;
  readonly completeAt: string | null;
  /** What the server is doing, or is about to. */
  readonly open: ModuleRequestView | null;
}

export interface ModuleInstallerOptions {
  readonly requests: ModuleRequests;
  readonly results: Pick<ModuleRequestResults, "follow">;
  /** Appends to the security audit. */
  readonly record: (record: SecurityAuditRecordInput) => Promise<unknown>;
}

export interface CreateModuleInstallerRoutesOptions extends AuthorizationMiddlewareOptions {
  readonly installer: ModuleInstallerOptions;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  readonly review: Pick<
    PermissionReview,
    "moduleHolders" | "permissionHolders" | "returningHolders"
  >;
  readonly snapshot: ModuleLifecycleSnapshot;
  readonly store: ModuleLifecycleStore;
  readonly configuration: {
    readonly store: ModuleConfigurationStore;
    readonly secrets: ModuleSecretSource;
  };
  readonly storage: ModuleStorageAvailability;
  readonly trustedOrigins: ReadonlySet<string>;
}

function byName(left: NamedModuleView, right: NamedModuleView): number {
  return (
    left.name.toLowerCase().localeCompare(right.name.toLowerCase(), "en") ||
    left.id.localeCompare(right.id, "en")
  );
}

function introduce(module: IntroducedModuleView): IntroducedModuleView {
  const { description, icon, id, name, version } = module;
  return {
    ...(description === undefined ? {} : { description }),
    ...(icon === undefined ? {} : { icon }),
    id,
    name,
    version,
  };
}

function requiredModules(access: readonly ModuleAccess[]): readonly string[] {
  return access.flatMap((entry) => (entry.kind === "module" && entry.required ? entry.module : []));
}

type ReadyFinding = Extract<ModuleFinding, { readonly state: "ready" }>;

const isReady = (finding: ModuleFinding): finding is ReadyFinding => finding.state === "ready";

/** The update found for an installed module, while it still replaces the version that is installed. */
export function moduleUpdate(
  findings: ModuleFindings | undefined,
  { id, version }: Pick<DiscoveredModule["manifest"], "id" | "version">,
): ReadyFinding | undefined {
  return findings?.modules
    .filter(isReady)
    .find(({ offer }) => offer.module.id === id && offer.replaces === version);
}

/** The digest from `{ "digest": … }`, and nothing beside it. */
async function readDigest(c: Context): Promise<string | undefined> {
  const body: unknown = await c.req.json().catch(() => undefined);
  if (typeof body !== "object" || body === null || Object.keys(body).join() !== "digest") {
    return undefined;
  }
  const { digest } = body as { readonly digest: unknown };
  return typeof digest === "string" && /^[0-9a-f]{64}$/u.test(digest) ? digest : undefined;
}

export function createModuleInstallerRoutes(options: CreateModuleInstallerRoutesOptions): Hono {
  const routes = new Hono();
  const { record, requests, results } = options.installer;
  const requireManage = requirePermission(options, CORE_MODULES_LIFECYCLE_MANAGE);
  const requireOwner = requirePlatformOwner({
    platformOwners: options.platformOwners,
    runtime: options.runtime,
  });
  const manifests = new Map<string, DiscoveredModule["manifest"]>(
    options.snapshot.discoveredModules.map(({ manifest }) => [manifest.id, manifest]),
  );
  const asking = [
    refuseCrossSite,
    requireTrustedOrigin(options.trustedOrigins),
    platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES),
  ] as const;

  /** What was found of modules that aren't installed, and still suits: the server looks again after a
   * change, and until then a module that has just been installed or removed is as this process has it. */
  const found = async () => {
    const findings = await requests.findings();
    return {
      findings,
      modules: (findings?.modules ?? []).filter(
        (finding) =>
          !manifests.has(findingModuleId(finding)) &&
          (!isReady(finding) || finding.offer.replaces === null),
      ),
    };
  };
  const namesIn = (modules: readonly ModuleFinding[]) => {
    const names = new Map(
      modules.map((finding) => {
        const { id, name } = isReady(finding) ? finding.offer.module : finding.module;
        return [id, name];
      }),
    );
    // A module that is neither installed nor found is named by its id, as a person would write it.
    return (id: string): NamedModuleView => ({
      id,
      name:
        manifests.get(id)?.name ??
        names.get(id) ??
        id.replaceAll("-", " ").replace(/^./u, (first) => first.toUpperCase()),
    });
  };
  const viewOfAccess = (
    access: ModuleAccess,
    named: (id: string) => NamedModuleView,
  ): ModuleAccessView =>
    access.kind === "module" ? { ...access, name: named(access.module).name } : access;
  /** `holders`: who has the reading permissions of the version that it replaces, when it replaces one. */
  const viewOfPackage = (
    { digest, offer }: ReadyFinding,
    named: (id: string) => NamedModuleView,
    holders: ReadonlyMap<string, PermissionHolders> = new Map(),
  ): ApprovedPackageView => ({
    digest,
    migrations: offer.migrations.length,
    people:
      offer.module.people === undefined
        ? null
        : modulePeopleView(offer.module.people, manifests.get(offer.module.id), {
            holders,
            manifests,
            named,
          }),
    repository: offer.repository,
    sha256: offer.sha256,
  });
  const viewOfUpdate = (
    finding: ReadyFinding,
    manifest: DiscoveredModule["manifest"],
    named: (id: string) => NamedModuleView,
    holders: ReadonlyMap<string, PermissionHolders>,
  ): ModuleUpdateView => {
    // A service that is called something else, or used for something else, is new too.
    const key = (access: ModuleAccess) =>
      JSON.stringify(access.kind === "module" ? [access.kind, access.module] : access);
    const now = new Set(moduleAccess(manifest).map(key));
    return {
      ...viewOfPackage(finding, named, holders),
      access: finding.offer.module.access.map((access) => ({
        ...viewOfAccess(access, named),
        isNew: !now.has(key(access)),
      })),
      version: finding.offer.module.version,
    };
  };
  const viewOfRequest = (
    id: string,
    { at, blockedBy, module, reason, state, step, verb }: ModuleRequestStatus,
    named: (id: string) => NamedModuleView,
  ): ModuleRequestView => ({
    at,
    blockedBy: blockedBy === null ? null : named(blockedBy),
    id,
    module,
    reason,
    state,
    step,
    verb,
  });
  /** The change that is open; when there is none and `looks`, a look that is. */
  const openRequest = async (looks: boolean) => {
    const open = (await requests.all()).filter(({ status }) => isOpenModuleRequest(status));
    return (
      open.findLast(({ status }) => status.verb !== "look") ?? (looks ? open.at(-1) : undefined)
    );
  };

  const installed = async (
    findings: ModuleFindings | undefined,
    named: (id: string) => NamedModuleView,
  ): Promise<readonly InstalledModuleView[]> => {
    const updates = new Map(
      [...manifests].flatMap(([id, manifest]) => {
        const update = moduleUpdate(findings, manifest);
        return update === undefined ? [] : [[id, update] as const];
      }),
    );
    const [configuration, settings, holders, reading] = await Promise.all([
      options.store.readConfiguration(),
      options.configuration.store.readSettings(),
      options.review.moduleHolders(),
      options.review.permissionHolders(
        [...updates].flatMap(([id, { offer }]) =>
          (offer.module.people?.data.kinds.length ?? 0) > 0 ? [id] : [],
        ),
      ),
    ]);
    const access = new Map(
      [...manifests].map(([id, manifest]) => [id, requiredModules(moduleAccess(manifest))]),
    );
    return resolveModuleLifecycleView(
      options.snapshot,
      configuration,
      { secrets: options.configuration.secrets, settings },
      options.storage,
    )
      .flatMap((view) => {
        const manifest = manifests.get(view.moduleId);
        if (manifest === undefined) {
          return [];
        }
        const { icon } = moduleManifestNavigation(manifest);
        const update = updates.get(view.moduleId);
        const { given = true, waits = false } = holders.get(view.moduleId) ?? {};
        return {
          ...introduce({ ...manifest, ...(icon === undefined ? {} : { icon }) }),
          accessGiven: given,
          accessWaits: waits,
          neededBy: [...access]
            .filter(([, needs]) => needs.includes(view.moduleId))
            .map(([id]) => named(id))
            .sort(byName),
          on: view.configured.enabled,
          restartRequired: view.restartRequired,
          screens: manifest.entrypoints.display !== undefined,
          state: view.runtime.state,
          update: update === undefined ? null : viewOfUpdate(update, manifest, named, reading),
        };
      })
      .sort(byName);
  };

  const viewOfFinding = (
    finding: ModuleFinding,
    returning: ReadonlyMap<string, ReturningHolders>,
    named: (id: string) => NamedModuleView,
  ): FoundModuleView => {
    switch (finding.state) {
      case "ready": {
        const { module } = finding.offer;
        const { returns = "none", waits = false } = returning.get(module.id) ?? {};
        return {
          ...introduce(module),
          ...viewOfPackage(finding, named),
          access: module.access.map((access) => viewOfAccess(access, named)),
          accessReturns: returns,
          accessWaits: waits,
          state: "ready",
        };
      }
      case "needs-module": {
        // One that is installed, but not in the version it needs, is named when nothing else is missing.
        const needs = requiredModules(finding.module.access);
        const missing = needs.filter((id) => !manifests.has(id));
        return {
          ...introduce(finding.module),
          needs: (missing.length === 0 ? needs : missing).map(named),
          state: "needs-module",
        };
      }
      case "needs-platform":
        return { ...introduce(finding.module), state: "needs-platform" };
    }
  };

  const isOwner = async (principal: EkklesiaPrincipal): Promise<boolean> =>
    isAuthenticatedPrincipal(principal) &&
    (await options.platformOwners.isActivePlatformOwner(principal.userId));

  // Every answer beneath the path, and the path's own.
  routes.use(`${MODULE_INSTALLER_PATH}/*`, async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
  });

  routes.get(MODULE_INSTALLER_PATH, refuseCrossSite, requireManage, async (c) => {
    try {
      const [available, owner, { findings, modules }, open] = await Promise.all([
        requests.listens(),
        isOwner(getAuthorizedPrincipal(c)),
        found(),
        openRequest(true),
      ]);
      const named = namesIn(modules);
      const returning = await options.review.returningHolders(
        new Map(
          (available ? modules.filter(isReady) : []).map(({ offer: { module, returns } }) => [
            module.id,
            { declares: observeModulePermissions(module), returns },
          ]),
        ),
      );
      return c.json(
        {
          available,
          completeAt: findings?.completeAt ?? null,
          found: available
            ? modules.map((finding) => viewOfFinding(finding, returning, named)).sort(byName)
            : [],
          installed: await installed(available ? findings : undefined, named),
          lookedAt: findings?.lookedAt ?? null,
          open: open === undefined ? null : viewOfRequest(open.id, open.status, named),
          owner,
        } satisfies ModuleInstallerResponse,
        200,
      );
    } catch {
      return c.json({ code: "MODULE_INSTALLER_READ_FAILED" }, 503);
    }
  });

  routes.get(`${MODULE_INSTALLER_PATH}/requests/:id`, refuseCrossSite, requireManage, async (c) => {
    const id = c.req.param("id");
    try {
      const status = await requests.told(id);
      return status === undefined
        ? c.json({ code: "NOT_FOUND" }, 404)
        : c.json(viewOfRequest(id, status, namesIn((await found()).modules)), 200);
    } catch {
      return c.json({ code: "MODULE_INSTALLER_READ_FAILED" }, 503);
    }
  });

  let lastTurn: Promise<unknown> = Promise.resolve();
  /** Finding nothing open, recording a request and making it are one step: nobody else's comes between
   * them. This is the only process that asks. What can't be done is answered as that, with no cause. */
  const inTurn = (work: () => Promise<Response>, c: Context): Promise<Response> => {
    const turn = lastTurn.then(work).catch(() => c.json({ code: "MODULE_REQUEST_FAILED" }, 503));
    lastTurn = turn;
    return turn;
  };

  /** Records the request, asks it of the server, and answers its id. */
  const ask = async (
    c: Context,
    request: ModuleRequest,
    approved: Readonly<Record<string, string>> = {},
    agreed: ReturnType<typeof agreedChanges> = [],
  ): Promise<Response> => {
    if (!(await requests.listens())) {
      return c.json({ code: "MODULE_INSTALLER_UNAVAILABLE" }, 409);
    }
    const open = await openRequest(request.verb === "look");
    if (open !== undefined) {
      // Looking twice at once finds nothing more.
      return request.verb === "look" && open.status.verb === "look"
        ? c.json({ id: open.id }, 202)
        : c.json({ code: "MODULE_CHANGE_OPEN" }, 409);
    }
    // Both gates admit only an Account.
    const accountId = (getAuthorizedPrincipal(c) as { readonly userId: EkklesiaUserId }).userId;
    const id = newModuleRequestId();
    const who = {
      actor: { id: accountId, kind: "account" },
      ...securityAuditContextFields(await serviceAuditContext(c, options.runtime, accountId)),
    } as const;
    await record(
      request.verb === "look"
        ? { ...who, action: "module.look" }
        : {
            ...who,
            action: "module.change.request",
            metadata: { ...approved, change: request.verb, requestId: id },
            targetId: request.module,
          },
    );
    // Whoever agrees to a change is recorded with what was new in it (ADR 0156 §8).
    if (request.verb !== "look") {
      for (const { change, id: item, part } of agreed) {
        await record({
          ...who,
          action: "module.change.people",
          metadata: { change, item, part, requestId: id },
          targetId: request.module,
        });
      }
    }
    await requests.ask(id, request);
    results.follow();
    return c.json({ id }, 202);
  };

  routes.post(`${MODULE_INSTALLER_PATH}/look`, ...asking, requireManage, (c) =>
    inTurn(() => ask(c, { verb: "look" }), c),
  );

  /** Asks for the package the owner was shown, while `offered` still is that one. The server checks it
   * once more, against its own copy. */
  const askForPackage = async (
    c: Context,
    verb: "install" | "update",
    module: string,
    offered: () => Promise<ModuleFinding | undefined>,
  ) => {
    const digest = await readDigest(c);
    if (digest === undefined) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    return inTurn(async () => {
      const finding = await offered();
      if (finding === undefined || !isReady(finding) || finding.digest !== digest) {
        return c.json({ code: "OFFER_CHANGED" }, 409);
      }
      const { module: approved, sha256 } = finding.offer;
      const replaced = manifests.get(module);
      return ask(
        c,
        { digest, module, verb },
        { ...recordedModuleVersion(approved.version), packageSha256: sha256 },
        approved.people === undefined
          ? []
          : agreedChanges(
              reviewModulePeople(approved.people, replaced && modulePeopleStatement(replaced)),
            ),
      );
    }, c);
  };
  routes.post(`${MODULE_PATH}/install`, ...asking, requireOwner, (c) => {
    const module = c.req.param("moduleId");
    return askForPackage(c, "install", module, async () =>
      (await found()).modules.find((finding) => findingModuleId(finding) === module),
    );
  });
  routes.post(`${MODULE_PATH}/update`, ...asking, requireOwner, (c) => {
    const module = c.req.param("moduleId");
    const manifest = manifests.get(module);
    return manifest === undefined
      ? c.json({ code: "MODULE_NOT_INSTALLED" }, 404)
      : askForPackage(c, "update", module, async () =>
          moduleUpdate(await requests.findings(), manifest),
        );
  });

  const askAboutInstalled = (c: Context, verb: "remove" | "restart", module: string) =>
    manifests.has(module)
      ? inTurn(() => ask(c, { module, verb }), c)
      : c.json({ code: "MODULE_NOT_INSTALLED" }, 404);
  routes.post(`${MODULE_PATH}/remove`, ...asking, requireOwner, (c) =>
    askAboutInstalled(c, "remove", c.req.param("moduleId")),
  );
  routes.post(`${MODULE_PATH}/restart`, ...asking, requireManage, (c) =>
    askAboutInstalled(c, "restart", c.req.param("moduleId")),
  );

  return routes;
}
