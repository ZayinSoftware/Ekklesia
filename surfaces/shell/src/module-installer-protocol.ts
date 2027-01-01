import type { EkklesiaHostConfig } from "./host-protocol.js";
import { exact, invalid, request } from "./installation-protocol.js";
import {
  count,
  flag,
  list,
  type NamedModule,
  oneOf,
  orNull,
  parseNamed,
  text,
  time,
  webAddress,
} from "./protocol-values.js";

export type { NamedModule } from "./protocol-values.js";

/**
 * How Discover and Installed read which modules there are, and ask the server to install one, update it,
 * take it back to the version before, remove it, or start again with it turned on or off (ADR 0143; the routes are
 * `apps/api/src/module-installer-routes.ts`).
 *
 * Part of the shell's protocol boundary, as `installation-protocol.ts` is, with its requests and its
 * failures. Every answer is parsed strictly, except that a step or a reason this page doesn't know is
 * still an answer, which has words for "anything else".
 */

export const MODULE_INSTALLER_PATH = "/api/v1/module-installer";

/** What a module can do. `module`: it works with another one. `service`: it talks to a service outside,
 * by the name and for the purpose the module states. */
export type ModuleAccess =
  | { readonly kind: "files" | "names" | "accounts" | "sign-up" | "screens" }
  | ({ readonly kind: "module"; readonly required: boolean } & NamedModule)
  | {
      readonly kind: "service";
      readonly id: string;
      readonly name: string;
      readonly purpose: string;
    };

interface IntroducedModule extends NamedModule {
  readonly version: string;
  readonly description?: string;
  /** The icon it declared, which this Dashboard may not know. */
  readonly icon?: string;
}

/** What an owner approves of a package: exactly this one, and what putting it in place does. */
interface ApprovedPackage {
  readonly digest: string;
  /** Where its releases are, a web address. */
  readonly repository: string;
  readonly sha256: string;
  readonly migrations: number;
}

export interface ModuleUpdate extends ApprovedPackage {
  readonly version: string;
  /** What the new version can do. `isNew`: the one that is here can't. */
  readonly access: readonly (ModuleAccess & { readonly isNew: boolean })[];
  /** Whether the owner can go back to the one that is here afterwards. */
  readonly back: boolean;
}

/** What becomes of who could use a module, once it is installed again or back on the version before. */
interface ReturningAccess {
  /** Whether whoever could use it then can again: `all` of it, or not all (`part`); `none` when nobody could,
   * or nobody lacks any of it now. */
  readonly accessReturns: "all" | "part" | "none";
  /** Whether some access to it then waits for review. */
  readonly accessWaits: boolean;
}

/** The version before an update, which the owner can go back to. */
export interface ModuleBack extends Omit<ApprovedPackage, "migrations">, ReturningAccess {
  readonly version: string;
  /** When it was replaced. */
  readonly until: string;
}

export interface InstalledModule extends IntroducedModule {
  /** What someone decided: it runs, or it is turned off. */
  readonly on: boolean;
  /** What the server did with it when it last started. */
  readonly state: "running" | "disabled" | "blocked";
  /** The two disagree until the server starts again. */
  readonly restartRequired: boolean;
  readonly screens: boolean;
  /** Whether somebody besides an owner can use it now; also when it has no permission to give. */
  readonly accessGiven: boolean;
  /** Whether some access to it waits for review. */
  readonly accessWaits: boolean;
  readonly neededBy: readonly NamedModule[];
  readonly update: ModuleUpdate | null;
  readonly back: ModuleBack | null;
}

export interface ModuleOffer extends IntroducedModule, ApprovedPackage, ReturningAccess {
  readonly state: "ready";
  readonly access: readonly ModuleAccess[];
}

/** A module that isn't installed: one to install, or one that waits for something else. */
export type FoundModule =
  | ModuleOffer
  | (IntroducedModule & { readonly state: "needs-module"; readonly needs: readonly NamedModule[] })
  | (IntroducedModule & { readonly state: "needs-platform" | "needs-release" });

/** A module that an update of the system left behind, since none of its versions ran on the new one. It
 * waits for one that does. */
export interface LeftModule extends IntroducedModule {
  /** The version that was found since, which its update installs; or what that one waits for. */
  readonly found: FoundModule | null;
}

export type ModuleChangeVerb = "install" | "update" | "back" | "remove" | "restart";

/** Where something that was asked of the server stands. */
export interface ModuleRequest {
  readonly id: string;
  readonly verb: ModuleChangeVerb | "look";
  readonly module: string | null;
  readonly state: "waiting" | "working" | "done" | "failed";
  readonly step: string | null;
  readonly reason: string | null;
  readonly blockedBy: NamedModule | null;
  readonly at: string;
}

export interface ModuleInstaller {
  /** Whether this server can change what is installed at all. */
  readonly available: boolean;
  /** Whether the viewer may. */
  readonly owner: boolean;
  readonly installed: readonly InstalledModule[];
  /** The other ones, but for those that are `left`. */
  readonly found: readonly FoundModule[];
  readonly left: readonly LeftModule[];
  /** The last look, and the last one that could ask about every module; `null` before the first. */
  readonly lookedAt: string | null;
  readonly completeAt: string | null;
  /** What the server is doing, or is about to. */
  readonly open: ModuleRequest | null;
}

/** What every module here says about itself, and the rest of `keys`. */
function introduced(
  value: unknown,
  keys: readonly string[],
): { readonly introduction: IntroducedModule; readonly rest: Record<string, unknown> } {
  const given = typeof value === "object" && value !== null ? value : {};
  const optional = ["description", "icon"].filter((key) => Object.hasOwn(given, key));
  const rest = exact(value, ["id", "name", "version", ...optional, ...keys]);
  return {
    introduction: {
      id: text(rest.id),
      name: text(rest.name),
      version: text(rest.version),
      ...(rest.description === undefined ? {} : { description: text(rest.description) }),
      ...(rest.icon === undefined ? {} : { icon: text(rest.icon) }),
    },
    rest,
  };
}

export function parseAccess(value: unknown): ModuleAccess {
  const { kind: given } = (value ?? {}) as { readonly kind?: unknown };
  if (given === "service") {
    const { name, purpose, service } = exact(value, ["kind", "name", "purpose", "service"]);
    return Object.freeze({
      id: text(service),
      kind: "service",
      name: text(name),
      purpose: text(purpose),
    });
  }
  if (given === "module") {
    const { module, name, required } = exact(value, ["kind", "module", "name", "required"]);
    return Object.freeze({
      id: text(module),
      kind: "module",
      name: text(name),
      required: flag(required),
    });
  }
  const { kind } = exact(value, ["kind"]);
  return Object.freeze({
    kind: oneOf(["files", "names", "accounts", "sign-up", "screens"] as const, kind),
  });
}

function parseSource(given: Record<string, unknown>): Omit<ApprovedPackage, "migrations"> {
  return {
    digest: text(given.digest),
    repository: webAddress(given.repository),
    sha256: text(given.sha256),
  };
}

function parsePackage(given: Record<string, unknown>): ApprovedPackage {
  return { ...parseSource(given), migrations: count(given.migrations) };
}

function parseUpdate(value: unknown): ModuleUpdate {
  const given = exact(value, [
    "access",
    "back",
    "digest",
    "migrations",
    "repository",
    "sha256",
    "version",
  ]);
  return Object.freeze({
    ...parsePackage(given),
    access: list((entry) => {
      const { isNew, ...access } = (entry ?? {}) as Record<string, unknown>;
      return Object.freeze({ ...parseAccess(access), isNew: flag(isNew) });
    }, given.access),
    back: flag(given.back),
    version: text(given.version),
  });
}

function parseReturning(given: Record<string, unknown>): ReturningAccess {
  return {
    accessReturns: oneOf(["all", "part", "none"] as const, given.accessReturns),
    accessWaits: flag(given.accessWaits),
  };
}

function parseBack(value: unknown): ModuleBack {
  const given = exact(value, [
    "accessReturns",
    "accessWaits",
    "digest",
    "repository",
    "sha256",
    "until",
    "version",
  ]);
  return Object.freeze({
    ...parseSource(given),
    ...parseReturning(given),
    until: time(given.until),
    version: text(given.version),
  });
}

function parseInstalled(value: unknown): InstalledModule {
  const { introduction, rest } = introduced(value, [
    "accessGiven",
    "accessWaits",
    "back",
    "neededBy",
    "on",
    "restartRequired",
    "screens",
    "state",
    "update",
  ]);
  return Object.freeze({
    ...introduction,
    accessGiven: flag(rest.accessGiven),
    accessWaits: flag(rest.accessWaits),
    back: orNull(parseBack, rest.back),
    neededBy: list(parseNamed, rest.neededBy),
    on: flag(rest.on),
    restartRequired: flag(rest.restartRequired),
    screens: flag(rest.screens),
    state: oneOf(["running", "disabled", "blocked"] as const, rest.state),
    update: orNull(parseUpdate, rest.update),
  });
}

function parseFound(value: unknown): FoundModule {
  switch ((value as { state?: unknown } | null)?.state) {
    case "ready": {
      const { introduction, rest } = introduced(value, [
        "access",
        "accessReturns",
        "accessWaits",
        "digest",
        "migrations",
        "repository",
        "sha256",
        "state",
      ]);
      return Object.freeze({
        ...introduction,
        ...parsePackage(rest),
        ...parseReturning(rest),
        access: list(parseAccess, rest.access),
        state: "ready",
      });
    }
    case "needs-module": {
      const { introduction, rest } = introduced(value, ["needs", "state"]);
      return Object.freeze({
        ...introduction,
        needs: list(parseNamed, rest.needs),
        state: "needs-module",
      });
    }
    case "needs-platform":
    case "needs-release": {
      const { introduction, rest } = introduced(value, ["state"]);
      return Object.freeze({
        ...introduction,
        state: oneOf(["needs-platform", "needs-release"] as const, rest.state),
      });
    }
    default:
      throw invalid();
  }
}

function parseLeft(value: unknown): LeftModule {
  const { introduction, rest } = introduced(value, ["found"]);
  return Object.freeze({ ...introduction, found: orNull(parseFound, rest.found) });
}

export function parseModuleRequest(value: unknown): ModuleRequest {
  const given = exact(value, [
    "at",
    "blockedBy",
    "id",
    "module",
    "reason",
    "state",
    "step",
    "verb",
  ]);
  return Object.freeze({
    at: time(given.at),
    blockedBy: orNull(parseNamed, given.blockedBy),
    id: text(given.id),
    module: orNull(text, given.module),
    reason: orNull(text, given.reason),
    state: oneOf(["waiting", "working", "done", "failed"] as const, given.state),
    step: orNull(text, given.step),
    verb: oneOf(["look", "install", "update", "back", "remove", "restart"] as const, given.verb),
  });
}

export function parseModuleInstaller(value: unknown): ModuleInstaller {
  const given = exact(value, [
    "available",
    "completeAt",
    "found",
    "installed",
    "left",
    "lookedAt",
    "open",
    "owner",
  ]);
  return Object.freeze({
    available: flag(given.available),
    completeAt: orNull(time, given.completeAt),
    found: list(parseFound, given.found),
    installed: list(parseInstalled, given.installed),
    left: list(parseLeft, given.left),
    lookedAt: orNull(time, given.lookedAt),
    open: orNull(parseModuleRequest, given.open),
    owner: flag(given.owner),
  });
}

/** Which modules there are, and what the server is doing about them. */
export async function readModuleInstaller(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<ModuleInstaller> {
  return parseModuleInstaller(
    await request(config, "GET", MODULE_INSTALLER_PATH, { kind: "none" }, "no-store", signal),
  );
}

/** Where one request stands. */
export async function readModuleRequest(
  config: EkklesiaHostConfig,
  id: string,
  signal?: AbortSignal,
): Promise<ModuleRequest> {
  return parseModuleRequest(
    await request(
      config,
      "GET",
      `${MODULE_INSTALLER_PATH}/requests/${encodeURIComponent(id)}`,
      { kind: "none" },
      "no-store",
      signal,
    ),
  );
}

/** Asks the server, and answers the request's id. */
async function ask(
  config: EkklesiaHostConfig,
  path: string,
  body: Readonly<Record<string, string>>,
): Promise<string> {
  const answer = await request(
    config,
    "POST",
    `${MODULE_INSTALLER_PATH}/${path}`,
    { kind: "json", value: body },
    "no-store",
    undefined,
  );
  return text(exact(answer, ["id"]).id);
}

const modulePath = (moduleId: string, verb: ModuleChangeVerb): string =>
  `modules/${encodeURIComponent(moduleId)}/${verb}`;

/** Looks for new releases now. */
export function askToLook(config: EkklesiaHostConfig): Promise<string> {
  return ask(config, "look", {});
}

/** Installs what `digest` names, which is what the owner was shown. */
export function askToInstall(
  config: EkklesiaHostConfig,
  moduleId: string,
  digest: string,
): Promise<string> {
  return ask(config, modulePath(moduleId, "install"), { digest });
}

/** Updates it to what `digest` names, which is what the owner was shown. */
export function askToUpdate(
  config: EkklesiaHostConfig,
  moduleId: string,
  digest: string,
): Promise<string> {
  return ask(config, modulePath(moduleId, "update"), { digest });
}

/** Goes back to the version before, which `digest` names. */
export function askToGoBack(
  config: EkklesiaHostConfig,
  moduleId: string,
  digest: string,
): Promise<string> {
  return ask(config, modulePath(moduleId, "back"), { digest });
}

export function askToRemove(config: EkklesiaHostConfig, moduleId: string): Promise<string> {
  return ask(config, modulePath(moduleId, "remove"), {});
}

/** Starts again, so that turning this module on or off takes effect. */
export function askToRestart(config: EkklesiaHostConfig, moduleId: string): Promise<string> {
  return ask(config, modulePath(moduleId, "restart"), {});
}

/** Turns a module on or off for the next start. Answers whether the server must start again for it. */
export async function setModuleEnabled(
  config: EkklesiaHostConfig,
  moduleId: string,
  enabled: boolean,
): Promise<boolean> {
  const answer = await request(
    config,
    "PUT",
    `/api/v1/module-lifecycle/${encodeURIComponent(moduleId)}/enabled`,
    { kind: "json", value: { enabled } },
    "no-store",
    undefined,
  );
  return flag((answer as { restartRequired?: unknown } | undefined)?.restartRequired);
}
