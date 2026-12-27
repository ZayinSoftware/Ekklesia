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
} from "@ekklesia/core/authorization";
import {
  type DiscoveredModule,
  findingModuleId,
  isOpenModuleRequest,
  type ModuleAccess,
  type ModuleConfigurationStore,
  type ModuleFinding,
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
  newModuleRequestId,
  recordedModuleVersion,
  resolveModuleLifecycleView,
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
import { requirePlatformOwner } from "./platform-owner-gate.js";
import { serviceAuditContext } from "./request-audit-context.js";

/**
 * Discover and Installed (ADR 0143): which modules there are and what they can do, and asking this
 * server to install one, remove one, or start again with one turned on or off.
 *
 * The API does none of it. It leaves the server one fixed request (`ModuleRequests`), and reads what the
 * server found and where a request stands.
 *
 * - Reading, looking for releases again, and starting again need `core.modules.lifecycle.manage`, which
 *   turning a module on or off needs too. Installing and removing are the platform owner's alone.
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
  /** Whether nobody but an owner can use it before being given access: every permission is restricted. */
  readonly restricted: boolean;
  /** The installed modules that need it. */
  readonly neededBy: readonly NamedModuleView[];
}

/** A module that isn't installed, as the last look found it. */
export type FoundModuleView = IntroducedModuleView &
  (
    | {
        readonly state: "ready";
        /** What the owner approves. */
        readonly digest: string;
        readonly access: readonly ModuleAccessView[];
        readonly repository: string;
        readonly sha256: string;
        /** How many migrations installing it applies. */
        readonly migrations: number;
      }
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
  /** Whether the viewer may install and remove. */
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
          (finding.state !== "ready" || finding.offer.replaces === null),
      ),
    };
  };
  const namesIn = (modules: readonly ModuleFinding[]) => {
    const names = new Map(
      modules.map((finding) => {
        const { id, name } = finding.state === "ready" ? finding.offer.module : finding.module;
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
    named: (id: string) => NamedModuleView,
  ): Promise<readonly InstalledModuleView[]> => {
    const [configuration, settings] = await Promise.all([
      options.store.readConfiguration(),
      options.configuration.store.readSettings(),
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
        return {
          ...introduce({ ...manifest, ...(icon === undefined ? {} : { icon }) }),
          neededBy: [...access]
            .filter(([, needs]) => needs.includes(view.moduleId))
            .map(([id]) => named(id))
            .sort(byName),
          on: view.configured.enabled,
          restartRequired: view.restartRequired,
          restricted: manifest.permissions.every(({ baseline }) => baseline === "restricted"),
          screens: manifest.entrypoints.display !== undefined,
          state: view.runtime.state,
        };
      })
      .sort(byName);
  };

  const viewOfFinding = (
    finding: ModuleFinding,
    named: (id: string) => NamedModuleView,
  ): FoundModuleView => {
    switch (finding.state) {
      case "ready": {
        const { migrations, module, repository, sha256 } = finding.offer;
        return {
          ...introduce(module),
          access: module.access.map((entry) =>
            entry.kind === "module" ? { ...entry, name: named(entry.module).name } : entry,
          ),
          digest: finding.digest,
          migrations: migrations.length,
          repository,
          sha256,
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
      return c.json(
        {
          available,
          completeAt: findings?.completeAt ?? null,
          found: available
            ? modules.map((finding) => viewOfFinding(finding, named)).sort(byName)
            : [],
          installed: await installed(named),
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
    await requests.ask(id, request);
    results.follow();
    return c.json({ id }, 202);
  };

  routes.post(`${MODULE_INSTALLER_PATH}/look`, ...asking, requireManage, (c) =>
    inTurn(() => ask(c, { verb: "look" }), c),
  );

  routes.post(`${MODULE_PATH}/install`, ...asking, requireOwner, async (c) => {
    const digest = await readDigest(c);
    if (digest === undefined) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    const module = c.req.param("moduleId");
    return inTurn(async () => {
      const offer = (await found()).modules.find(
        (finding) => finding.state === "ready" && findingModuleId(finding) === module,
      );
      // The owner approves what they were shown. The server checks it once more, against its own copy.
      return offer?.state !== "ready" || offer.digest !== digest
        ? c.json({ code: "OFFER_CHANGED" }, 409)
        : ask(
            c,
            { digest, module, verb: "install" },
            {
              ...recordedModuleVersion(offer.offer.module.version),
              packageSha256: offer.offer.sha256,
            },
          );
    }, c);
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
