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
  type PermissionReview,
  type ReturningHolders,
} from "@ekklesia/core/authorization";
import {
  type DiscoveredModule,
  findingModuleId,
  isOpenModuleRequest,
  type LeftModule,
  type ModuleAccess,
  type ModuleBack,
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
  newModuleRequestId,
  observeModulePermissions,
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
import { createTurns } from "./one-at-a-time.js";
import { requirePlatformOwner } from "./platform-owner-gate.js";
import { serviceAuditContext } from "./request-audit-context.js";

/**
 * Discover and Installed (ADR 0143): which modules there are and what they can do, and asking this
 * server to install one, update it, take it back to the version before, remove it, or start again with it
 * turned on or off.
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
}

export interface ModuleUpdateView extends ApprovedPackageView {
  readonly version: string;
  /** What the new version can do, and which of it the installed one can't. */
  readonly access: readonly (ModuleAccessView & { readonly isNew: boolean })[];
  /** Whether the owner can go back to the installed version afterwards. */
  readonly back: boolean;
}

/** What becomes of who could use a module, once it is installed again or back on the version before (ADR 0143 §8). */
interface ReturningAccessView {
  /** Whether whoever could use it then can again: `all` of it, or not all (`part`); `none` when nobody could,
   * or nobody lacks any of it now. */
  readonly accessReturns: ReturningHolders["returns"];
  /** Whether some access to it then waits for review. */
  readonly accessWaits: boolean;
}

/** The version before an update, which the owner can go back to (ADR 0143 §7). */
export interface ModuleBackView
  extends Omit<ApprovedPackageView, "migrations">,
    ReturningAccessView {
  readonly version: string;
  /** When it was replaced. */
  readonly until: string;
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
  readonly back: ModuleBackView | null;
}

/** A module that isn't installed, as the last look found it. */
export type FoundModuleView = IntroducedModuleView &
  (
    | (ApprovedPackageView &
        ReturningAccessView & {
          readonly state: "ready";
          readonly access: readonly ModuleAccessView[];
        })
    | { readonly state: "needs-module"; readonly needs: readonly NamedModuleView[] }
    | { readonly state: "needs-platform" | "needs-release" }
  );

/** A module that an update of the platform left behind, in the version it had (ADR 0176). It waits for one
 * that suits, and installing that one is its update. */
export interface LeftModuleView extends IntroducedModuleView {
  /** The version of it that was found since, or what that one waits for. */
  readonly found: FoundModuleView | null;
}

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
  /** The other ones, but for those that are `left`. */
  readonly found: readonly FoundModuleView[];
  readonly left: readonly LeftModuleView[];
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
  readonly review: Pick<PermissionReview, "moduleHolders" | "returningHolders">;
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

/** Whether something is new to an installed module: what its newer version can do, and it can't. A service that is
 * called something else, or used for something else, is new too. */
export function newAccess(
  manifest: DiscoveredModule["manifest"],
): (access: ModuleAccess) => boolean {
  const key = (access: ModuleAccess) =>
    JSON.stringify(access.kind === "module" ? [access.kind, access.module] : access);
  const now = new Set(moduleAccess(manifest).map(key));
  return (access) => !now.has(key(access));
}

function requiredModules(access: readonly ModuleAccess[]): readonly string[] {
  return access.flatMap((entry) => (entry.kind === "module" && entry.required ? entry.module : []));
}

type ReadyFinding = Extract<ModuleFinding, { readonly state: "ready" }>;

const isReady = (finding: ModuleFinding): finding is ReadyFinding => finding.state === "ready";

/** The update found for an installed module, while it still replaces the version that is installed. */
function moduleUpdate(
  findings: ModuleFindings | undefined,
  { id, version }: Pick<DiscoveredModule["manifest"], "id" | "version">,
): ReadyFinding | undefined {
  return findings?.modules
    .filter(isReady)
    .find(({ offer }) => offer.module.id === id && offer.replaces === version);
}

/** The version before that an installed module can go back to, while the version that replaced it is installed. */
function moduleBack(
  findings: ModuleFindings | undefined,
  { id, version }: Pick<DiscoveredModule["manifest"], "id" | "version">,
): ModuleBack | undefined {
  return findings?.back.find(({ offer }) => offer.module === id && offer.replaces === version);
}

/** The modules that an update of the platform left behind, and that aren't there again: the server looks
 * again after a change, and until then the ones that are here are as this process has them. */
function leftModules(
  findings: ModuleFindings | undefined,
  installed: ReadonlySet<string>,
): readonly LeftModule[] {
  return (findings?.left ?? []).filter(({ id }) => !installed.has(id));
}

/** How many of the modules on Installed have an update that is ready. */
export function countModuleUpdates(
  findings: ModuleFindings | undefined,
  installed: readonly DiscoveredModule["manifest"][],
): number {
  const left = leftModules(findings, new Set(installed.map(({ id }) => id)));
  return [
    ...installed.filter((manifest) => moduleUpdate(findings, manifest) !== undefined),
    ...left.filter(({ id }) =>
      findings?.modules.some((finding) => isReady(finding) && findingModuleId(finding) === id),
    ),
  ].length;
}

/** What an owner approves: this package, by the digest of the offer it was shown with. */
interface OfferedPackage {
  readonly digest: string;
  readonly version: string;
  readonly sha256: string;
}

function offeredBy(finding: ModuleFinding | undefined): OfferedPackage | undefined {
  return finding === undefined || !isReady(finding)
    ? undefined
    : {
        digest: finding.digest,
        sha256: finding.offer.sha256,
        version: finding.offer.module.version,
      };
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
  const installedIds: ReadonlySet<string> = new Set(manifests.keys());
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
      left: leftModules(findings, installedIds),
      modules: (findings?.modules ?? []).filter(
        (finding) =>
          !manifests.has(findingModuleId(finding)) &&
          (!isReady(finding) || finding.offer.replaces === null),
      ),
    };
  };
  const namesIn = (modules: readonly ModuleFinding[], left: readonly LeftModule[]) => {
    const names = new Map(
      [
        ...left,
        ...modules.map((finding) => (isReady(finding) ? finding.offer.module : finding.module)),
      ].map(({ id, name }) => [id, name]),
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
  const viewOfPackage = ({ digest, offer }: ReadyFinding): ApprovedPackageView => ({
    digest,
    migrations: offer.migrations.length,
    repository: offer.repository,
    sha256: offer.sha256,
  });
  const viewOfUpdate = (
    finding: ReadyFinding,
    manifest: DiscoveredModule["manifest"],
    named: (id: string) => NamedModuleView,
  ): ModuleUpdateView => {
    const isNew = newAccess(manifest);
    return {
      ...viewOfPackage(finding),
      access: finding.offer.module.access.map((access) => ({
        ...viewOfAccess(access, named),
        isNew: isNew(access),
      })),
      back: finding.offer.back === true,
      version: finding.offer.module.version,
    };
  };
  const viewOfReturning = (holders: ReturningHolders | undefined): ReturningAccessView => ({
    accessReturns: holders?.returns ?? "none",
    accessWaits: holders?.waits ?? false,
  });
  const viewOfBack = (
    { digest, offer }: ModuleBack,
    holders: ReturningHolders | undefined,
  ): ModuleBackView => ({
    ...viewOfReturning(holders),
    digest,
    repository: offer.repository,
    sha256: offer.sha256,
    until: offer.until,
    version: offer.version,
  });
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
    returning: ReadonlyMap<string, ReturningHolders>,
    named: (id: string) => NamedModuleView,
  ): Promise<readonly InstalledModuleView[]> => {
    const [configuration, settings, holders] = await Promise.all([
      options.store.readConfiguration(),
      options.configuration.store.readSettings(),
      options.review.moduleHolders(),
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
        const update = moduleUpdate(findings, manifest);
        const back = moduleBack(findings, manifest);
        const { given = true, waits = false } = holders.get(view.moduleId) ?? {};
        return {
          ...introduce({ ...manifest, ...(icon === undefined ? {} : { icon }) }),
          accessGiven: given,
          accessWaits: waits,
          back: back === undefined ? null : viewOfBack(back, returning.get(view.moduleId)),
          neededBy: [...access]
            .filter(([, needs]) => needs.includes(view.moduleId))
            .map(([id]) => named(id))
            .sort(byName),
          on: view.configured.enabled,
          restartRequired: view.restartRequired,
          screens: manifest.entrypoints.display !== undefined,
          state: view.runtime.state,
          update: update === undefined ? null : viewOfUpdate(update, manifest, named),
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
        return {
          ...introduce(module),
          ...viewOfPackage(finding),
          ...viewOfReturning(returning.get(module.id)),
          access: module.access.map((access) => viewOfAccess(access, named)),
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
      case "needs-release":
        return { ...introduce(finding.module), state: finding.state };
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
      const [available, owner, { findings, left, modules }, open] = await Promise.all([
        requests.listens(),
        isOwner(getAuthorizedPrincipal(c)),
        found(),
        openRequest(true),
      ]);
      const named = namesIn(modules, left);
      const coming = available
        ? [
            ...modules
              .filter(isReady)
              .map(({ offer: { module, returns } }) => ({ module, returns })),
            ...[...manifests.values()].flatMap((manifest) => {
              const offer = moduleBack(findings, manifest)?.offer;
              return offer === undefined
                ? []
                : [{ module: { ...offer, id: offer.module }, returns: offer.returns }];
            }),
          ]
        : [];
      const returning = await options.review.returningHolders(
        new Map(
          coming.map(({ module, returns }) => [
            module.id,
            { declares: observeModulePermissions(module), returns },
          ]),
        ),
      );
      const views = available
        ? modules.map((finding) => viewOfFinding(finding, returning, named)).sort(byName)
        : [];
      const leftIds = new Set(left.map(({ id }) => id));
      return c.json(
        {
          available,
          completeAt: findings?.completeAt ?? null,
          found: views.filter(({ id }) => !leftIds.has(id)),
          installed: await installed(available ? findings : undefined, returning, named),
          left: left
            .map((module) => ({
              ...introduce(module),
              found: views.find(({ id }) => id === module.id) ?? null,
            }))
            .sort(byName),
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
      if (status === undefined) {
        return c.json({ code: "NOT_FOUND" }, 404);
      }
      const { left, modules } = await found();
      return c.json(viewOfRequest(id, status, namesIn(modules, left)), 200);
    } catch {
      return c.json({ code: "MODULE_INSTALLER_READ_FAILED" }, 503);
    }
  });

  const turns = createTurns();
  /** Finding nothing open, recording a request and making it are one step. What can't be done is answered as
   * that, with no cause. */
  const inTurn = (work: () => Promise<Response>, c: Context): Promise<Response> =>
    turns(work).catch(() => c.json({ code: "MODULE_REQUEST_FAILED" }, 503));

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

  /** Asks for the package the owner was shown, while `offered` still is that one. The server checks it
   * once more, against its own copy. */
  const askForPackage = async (
    c: Context,
    verb: "install" | "update" | "back",
    module: string,
    offered: () => Promise<OfferedPackage | undefined>,
  ) => {
    const digest = await readDigest(c);
    if (digest === undefined) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    return inTurn(async () => {
      const offer = await offered();
      if (offer?.digest !== digest) {
        return c.json({ code: "OFFER_CHANGED" }, 409);
      }
      return ask(
        c,
        { digest, module, verb },
        { ...recordedModuleVersion(offer.version), packageSha256: offer.sha256 },
      );
    }, c);
  };
  routes.post(`${MODULE_PATH}/install`, ...asking, requireOwner, (c) => {
    const module = c.req.param("moduleId");
    return askForPackage(c, "install", module, async () =>
      offeredBy((await found()).modules.find((finding) => findingModuleId(finding) === module)),
    );
  });
  /** The same, for a module that is installed: another version of it. */
  const changesTo = (
    verb: "update" | "back",
    offered: (
      findings: ModuleFindings | undefined,
      manifest: DiscoveredModule["manifest"],
    ) => OfferedPackage | undefined,
  ) =>
    routes.post(`${MODULE_PATH}/${verb}`, ...asking, requireOwner, (c) => {
      const module = c.req.param("moduleId");
      const manifest = manifests.get(module);
      return manifest === undefined
        ? c.json({ code: "MODULE_NOT_INSTALLED" }, 404)
        : askForPackage(c, verb, module, async () => offered(await requests.findings(), manifest));
    });
  changesTo("update", (findings, manifest) => offeredBy(moduleUpdate(findings, manifest)));
  changesTo("back", (findings, manifest) => {
    const back = moduleBack(findings, manifest);
    return back === undefined ? undefined : { digest: back.digest, ...back.offer };
  });

  const askAbout = (c: Context, request: ModuleRequest, isThere: () => Promise<boolean>) =>
    inTurn(
      async () =>
        (await isThere()) ? ask(c, request) : c.json({ code: "MODULE_NOT_INSTALLED" }, 404),
      c,
    );
  routes.post(`${MODULE_PATH}/remove`, ...asking, requireOwner, (c) => {
    const module = c.req.param("moduleId");
    // One that an update left behind isn't waited for any more.
    return askAbout(
      c,
      { module, verb: "remove" },
      async () =>
        manifests.has(module) || (await found()).left.some((waiting) => waiting.id === module),
    );
  });
  routes.post(`${MODULE_PATH}/restart`, ...asking, requireManage, (c) => {
    const module = c.req.param("moduleId");
    return askAbout(c, { module, verb: "restart" }, async () => manifests.has(module));
  });

  return routes;
}
