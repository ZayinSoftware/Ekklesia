import type { EkklesiaHostConfig } from "./host-protocol.js";
import { exact, invalid, request } from "./installation-protocol.js";

/**
 * How Discover and Installed read which modules there are, and ask the server to install one, remove
 * one, or start again with one turned on or off (ADR 0143; the routes are
 * `apps/api/src/module-installer-routes.ts`).
 *
 * Part of the shell's protocol boundary, as `installation-protocol.ts` is, with its requests and its
 * failures. Every answer is parsed strictly, except that a step or a reason this page doesn't know is
 * still an answer, which has words for "anything else".
 */

export const MODULE_INSTALLER_PATH = "/api/v1/module-installer";

/** A module by name, as a person knows it. */
export interface NamedModule {
  readonly id: string;
  readonly name: string;
}

/** What a module can do. `module`: it works with another one. */
export type ModuleAccess =
  | { readonly kind: "files" | "names" | "accounts" | "sign-up" | "screens" }
  | ({ readonly kind: "module"; readonly required: boolean } & NamedModule);

interface IntroducedModule extends NamedModule {
  readonly version: string;
  readonly description?: string;
  /** The icon it declared, which this Dashboard may not know. */
  readonly icon?: string;
}

export interface InstalledModule extends IntroducedModule {
  /** What someone decided: it runs, or it is turned off. */
  readonly on: boolean;
  /** What the server did with it when it last started. */
  readonly state: "running" | "disabled" | "blocked";
  /** The two disagree until the server starts again. */
  readonly restartRequired: boolean;
  readonly screens: boolean;
  /** Whether nobody but an owner can use it before being given access. */
  readonly restricted: boolean;
  readonly neededBy: readonly NamedModule[];
}

export interface ModuleOffer extends IntroducedModule {
  readonly state: "ready";
  /** What the owner approves: exactly this package, and what installing it does. */
  readonly digest: string;
  readonly access: readonly ModuleAccess[];
  readonly repository: string;
  readonly sha256: string;
  readonly migrations: number;
}

/** A module that isn't installed: one to install, or one that waits for something else. */
export type FoundModule =
  | ModuleOffer
  | (IntroducedModule & { readonly state: "needs-module"; readonly needs: readonly NamedModule[] })
  | (IntroducedModule & { readonly state: "needs-platform" });

export type ModuleChangeVerb = "install" | "remove" | "restart";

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
  /** Whether this server can install and remove at all. */
  readonly available: boolean;
  /** Whether the viewer may. */
  readonly owner: boolean;
  readonly installed: readonly InstalledModule[];
  readonly found: readonly FoundModule[];
  /** The last look, and the last one that could ask about every module; `null` before the first. */
  readonly lookedAt: string | null;
  readonly completeAt: string | null;
  /** What the server is doing, or is about to. */
  readonly open: ModuleRequest | null;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 1024) {
    throw invalid();
  }
  return value;
}

function flag(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw invalid();
  }
  return value;
}

function time(value: unknown): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw invalid();
  }
  return value;
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalid();
  }
  return value;
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T {
  const known = values.find((candidate) => candidate === value);
  if (known === undefined) {
    throw invalid();
  }
  return known;
}

function orNull<T>(parse: (value: unknown) => T, value: unknown): T | null {
  return value === null ? null : parse(value);
}

function list<T>(parse: (value: unknown) => T, value: unknown): readonly T[] {
  if (!Array.isArray(value)) {
    throw invalid();
  }
  return Object.freeze(value.map(parse));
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

function parseNamed(value: unknown): NamedModule {
  const { id, name } = exact(value, ["id", "name"]);
  return Object.freeze({ id: text(id), name: text(name) });
}

function parseAccess(value: unknown): ModuleAccess {
  if ((value as { kind?: unknown } | null)?.kind === "module") {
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

function parseInstalled(value: unknown): InstalledModule {
  const { introduction, rest } = introduced(value, [
    "neededBy",
    "on",
    "restartRequired",
    "restricted",
    "screens",
    "state",
  ]);
  return Object.freeze({
    ...introduction,
    neededBy: list(parseNamed, rest.neededBy),
    on: flag(rest.on),
    restartRequired: flag(rest.restartRequired),
    restricted: flag(rest.restricted),
    screens: flag(rest.screens),
    state: oneOf(["running", "disabled", "blocked"] as const, rest.state),
  });
}

function parseFound(value: unknown): FoundModule {
  switch ((value as { state?: unknown } | null)?.state) {
    case "ready": {
      const { introduction, rest } = introduced(value, [
        "access",
        "digest",
        "migrations",
        "repository",
        "sha256",
        "state",
      ]);
      return Object.freeze({
        ...introduction,
        access: list(parseAccess, rest.access),
        digest: text(rest.digest),
        migrations: count(rest.migrations),
        repository: text(rest.repository),
        sha256: text(rest.sha256),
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
      return Object.freeze({
        ...introduced(value, ["state"]).introduction,
        state: "needs-platform",
      });
    default:
      throw invalid();
  }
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
    verb: oneOf(["look", "install", "remove", "restart"] as const, given.verb),
  });
}

export function parseModuleInstaller(value: unknown): ModuleInstaller {
  const given = exact(value, [
    "available",
    "completeAt",
    "found",
    "installed",
    "lookedAt",
    "open",
    "owner",
  ]);
  return Object.freeze({
    available: flag(given.available),
    completeAt: orNull(time, given.completeAt),
    found: list(parseFound, given.found),
    installed: list(parseInstalled, given.installed),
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
