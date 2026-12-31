import {
  EXTERNAL_CONNECTION_NAME_MAX_LENGTH,
  EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH,
  isClassifiedManifest,
  isModuleNavigationIcon,
  moduleContentDeclarationSchema,
  moduleDataDeclarationSchema,
  moduleExternalRecipientDeclarationSchema,
  type ModuleManifest,
  type ModuleNavigationIcon,
  moduleExternalConnectionDeclarationSchema,
  moduleIdSchema,
  moduleManifestNavigation,
  namespaceOwnerOf,
  permissionIdSchema,
  scopeTypeIdSchema,
  semanticVersionRangeSchema,
  semanticVersionSchema,
} from "@ekklesia/contracts";
import type { ReadonlyModuleManifest } from "./discovery.js";
import { type ModulePeopleStatement, modulePeopleStatement } from "./module-information.js";
import { type ModulePermission, modulePermissions } from "./permissions.js";

/**
 * What the server found when it looked for modules, and what became of what it was asked (ADR 0143
 * §3, §4): `deploy/ekklesia-install` writes both, and the Dashboard's API reads them.
 *
 * An **offer** is one version of one module, checked before anyone is asked about it: who it is, what
 * it can do, its package's digest, and the migrations installing it would apply. The installer keeps
 * the offer's own bytes, and their SHA-256 is what the owner approves: nothing in it can change
 * between the review and the installation.
 *
 * **Strict.** Each document is read whole or not at all: an unknown key, a wrong format, or a value
 * outside its rule, and it is unreadable. Nothing here holds a path, a log, or a cause.
 */
export const MODULE_OFFER_FORMAT = 1;
/** Far more than the catalog's modules need, with what each says about people (at most
 * `MODULE_DATA_MAX_LENGTH`); anything larger is refused unread. */
export const MODULE_FINDINGS_MAX_BYTES = 1024 * 1024;

/** What introduces a module to a person. Every manifest version states these fields alike. */
export interface ModuleIntroduction {
  readonly id: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly version: string;
}

/**
 * What a module can do, as fixed kinds the Dashboard has plain words for (ADR 0143 §9). They come from
 * the manifest by `moduleAccess` alone; the module writes none of the words, but a service's.
 *
 * - `files`: it keeps files (the manifest declares storage buckets);
 * - `names`: it reads people's names (`account.displayNames`, ADR 0075);
 * - `accounts`: it is told when an account changes (`account.events`, ADR 0085);
 * - `sign-up`: it adds a step after someone signs up (`account.postRegistrationSteps`, ADR 0075 §6);
 * - `screens`: it shows its own page on a paired screen (`entrypoints.display`);
 * - `module`: it works with another module; `required` when it can't be installed without it;
 * - `service`: it talks to a service outside (`externalConnections`). The name and the purpose are the
 *   module's own statement, which nothing here checks or enforces. Only of a manifest of version 11: a later
 *   one says more about each service, in `ModuleDescription.people`.
 */
export type ModuleAccess =
  | { readonly kind: "files" | "names" | "accounts" | "sign-up" | "screens" }
  | { readonly kind: "module"; readonly module: string; readonly required: boolean }
  | {
      readonly kind: "service";
      readonly service: string;
      readonly name: string;
      readonly purpose: string;
    };

/** One module's version, as its verified package says it is. */
export interface ModuleDescription extends ModuleIntroduction {
  /** The package's target: `any`, or the platform it was built for (ADR 0049). */
  readonly target: string;
  /** The platform versions it runs on. */
  readonly platform: string;
  readonly icon?: ModuleNavigationIcon;
  readonly access: readonly ModuleAccess[];
  /** What it declares: who can use it once it is installed again follows from it (ADR 0143 §8). */
  readonly permissions: readonly ModulePermission[];
  /** What it says about people (ADR 0156). Absent when its manifest is older and doesn't say it. */
  readonly people?: ModulePeopleStatement;
}

export interface ModuleOffer {
  readonly format: typeof MODULE_OFFER_FORMAT;
  readonly module: ModuleDescription;
  readonly repository: string;
  /** The package's SHA-256: the offer names one package and no other. */
  readonly sha256: string;
  readonly prerelease: boolean;
  /** The version it replaces, when the module is installed. */
  readonly replaces: string | null;
  /** The migrations installing it applies, in order. */
  readonly migrations: readonly { readonly id: string; readonly sha256: string }[];
  /** The permissions given back with it: those that were active when it was removed here (ADR 0143 §8).
   * Each works again as far as it still declares it; any other suspended one waits for review. */
  readonly returns: readonly string[];
}

/**
 * What a look found for one module:
 *
 * - `ready`: it can be installed, or updated, now; `digest` is the SHA-256 of the offer's kept bytes;
 * - `needs-platform`: its newest release needs a newer platform, and no other one suits;
 * - `needs-module`: it needs another module, or another version of one, first.
 *
 * A module with nothing to say, such as an installed one that is current, isn't listed.
 */
export type ModuleFinding =
  | { readonly state: "ready"; readonly digest: string; readonly offer: ModuleOffer }
  | { readonly state: "needs-platform"; readonly module: ModuleIntroduction }
  | { readonly state: "needs-module"; readonly module: ModuleDescription };

export interface ModuleFindings {
  readonly format: typeof MODULE_OFFER_FORMAT;
  /** The last look, and the last one that could ask about every module: the same when it went well. */
  readonly lookedAt: string;
  readonly completeAt: string | null;
  readonly modules: readonly ModuleFinding[];
}

export const MODULE_REQUEST_VERBS = Object.freeze([
  "look",
  "install",
  "update",
  "remove",
  "restart",
] as const);
export const MODULE_REQUEST_STATES = Object.freeze([
  "waiting",
  "working",
  "done",
  "failed",
] as const);
/** Where a change that is being made stands. */
export const MODULE_REQUEST_STEPS = Object.freeze([
  "looking",
  "checking",
  "stopping",
  "changing",
  "starting",
  "undoing",
] as const);

/**
 * Why something asked for was not done. Each has plain words in the Dashboard; the server's own log
 * has the rest.
 *
 * - `BUSY`: the server is doing something a module change must not interrupt, such as an upgrade;
 * - `OFFER_CHANGED`: the offer isn't the current one any more, so what there is now is read first;
 * - `NOT_INSTALLED`, `ALREADY_INSTALLED`: the module isn't there, or already is;
 * - `REQUIRED`: another installed module needs it (`blockedBy`);
 * - `NEEDS_MODULE`: it needs another module, or another version of one;
 * - `CHECK_FAILED`: its package didn't pass the checks made right before installing;
 * - `NO_SPACE`: the server's disk is too full;
 * - `NOT_STARTED`: it didn't start, or the platform wasn't well with it, and what was there is back;
 * - `NOT_UNDONE`: what was there could not be put back, and the server needs a person;
 * - `FAILED`: anything else.
 */
export const MODULE_REQUEST_REASONS = Object.freeze([
  "BUSY",
  "OFFER_CHANGED",
  "NOT_INSTALLED",
  "ALREADY_INSTALLED",
  "REQUIRED",
  "NEEDS_MODULE",
  "CHECK_FAILED",
  "NO_SPACE",
  "NOT_STARTED",
  "NOT_UNDONE",
  "FAILED",
] as const);

export type ModuleRequestVerb = (typeof MODULE_REQUEST_VERBS)[number];
export type ModuleRequestState = (typeof MODULE_REQUEST_STATES)[number];
export type ModuleRequestStep = (typeof MODULE_REQUEST_STEPS)[number];
export type ModuleRequestReason = (typeof MODULE_REQUEST_REASONS)[number];

/** What became of one request. The server states every state but `waiting`: it hasn't taken it up yet. */
export interface ModuleRequestStatus {
  readonly format: typeof MODULE_OFFER_FORMAT;
  readonly verb: ModuleRequestVerb;
  /** The module it is about; `null` for a look. */
  readonly module: string | null;
  readonly state: ModuleRequestState;
  /** While `working`. */
  readonly step: ModuleRequestStep | null;
  /** When `failed`. */
  readonly reason: ModuleRequestReason | null;
  readonly blockedBy: string | null;
  readonly at: string;
}

export function moduleAccess(manifest: ReadonlyModuleManifest): readonly ModuleAccess[] {
  const access: ModuleAccess[] = [];
  if (manifest.storage.buckets.length > 0) {
    access.push({ kind: "files" });
  }
  if (isClassifiedManifest(manifest)) {
    const { displayNames, events, postRegistrationSteps } = manifest.account;
    if (displayNames) {
      access.push({ kind: "names" });
    }
    if (events.length > 0) {
      access.push({ kind: "accounts" });
    }
    if (postRegistrationSteps.length > 0) {
      access.push({ kind: "sign-up" });
    }
  }
  if (manifest.entrypoints.display !== undefined) {
    access.push({ kind: "screens" });
  }
  const { capabilities, modules } = manifest.dependencies;
  const required = new Set([
    ...Object.keys(modules.required),
    ...Object.keys(capabilities.required).map(namespaceOwnerOf),
  ]);
  const others = new Set([
    ...required,
    ...Object.keys(modules.optional),
    ...Object.keys(capabilities.optional).map(namespaceOwnerOf),
    ...manifest.contributions.map((contribution) => namespaceOwnerOf(contribution.capability)),
  ]);
  others.delete(manifest.id);
  for (const module of [...others].sort()) {
    access.push({ kind: "module", module, required: required.has(module) });
  }
  // From version 12 on they are among what the module says about people, with what each of them gets.
  if ("externalConnections" in manifest && !("content" in manifest)) {
    for (const { id, name, purpose } of manifest.externalConnections) {
      access.push({ kind: "service", service: id, name, purpose });
    }
  }
  return Object.freeze(access);
}

export function introduceModule(introduction: ModuleIntroduction): ModuleIntroduction {
  const { description, id, name, version } = introduction;
  return { id, name, ...(description === undefined ? {} : { description }), version };
}

export function describeModule(manifest: ModuleManifest, target: string): ModuleDescription {
  const { icon } = moduleManifestNavigation(manifest);
  const people = modulePeopleStatement(manifest);
  return {
    ...introduceModule(manifest),
    target,
    platform: manifest.compatibility.platform,
    ...(icon === undefined ? {} : { icon }),
    access: moduleAccess(manifest),
    permissions: modulePermissions(manifest),
    ...(people === undefined ? {} : { people }),
  };
}

// --- Reading ------------------------------------------------------------------------------------

class Unreadable extends Error {}

type Read<T> = (value: unknown) => T;

const DIGEST = /^[0-9a-f]{64}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;
const TARGET = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const REPOSITORY = /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/u;
const MIGRATION = /^[a-z][a-z0-9-]*:[A-Za-z0-9_-]{1,200}$/u;

function unreadable(): never {
  throw new Unreadable();
}

function matching(pattern: RegExp): Read<string> {
  return (value) => (typeof value === "string" && pattern.test(value) ? value : unreadable());
}

/** One of the manifest contract's own rules, so a value means here what it means there. */
function contract(schema: {
  safeParse(value: unknown): { readonly success: boolean };
}): Read<string> {
  return (value) =>
    typeof value === "string" && schema.safeParse(value).success ? value : unreadable();
}

/** A part of the manifest, held whole to the rules it was written under. */
function part<T>(schema: {
  safeParse(value: unknown): { readonly success: boolean; readonly data?: T };
}): Read<T> {
  return (value) => schema.safeParse(value).data ?? unreadable();
}

function oneOf<const T extends string>(values: readonly T[]): Read<T> {
  return (value) => values.find((candidate) => candidate === value) ?? unreadable();
}

function words(maximum: number): Read<string> {
  return (value) =>
    typeof value === "string" &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= maximum
      ? value
      : unreadable();
}

function nullable<T>(read: Read<T>): Read<T | null> {
  return (value) => (value === null ? null : read(value));
}

function listOf<T>(read: Read<T>): Read<readonly T[]> {
  return (value) => (Array.isArray(value) ? value.map(read) : unreadable());
}

const flag: Read<boolean> = (value) => (typeof value === "boolean" ? value : unreadable());
const moduleId = contract(moduleIdSchema);
const version = contract(semanticVersionSchema);
const permission = contract(permissionIdSchema);
const icon: Read<ModuleNavigationIcon> = (value) =>
  isModuleNavigationIcon(value) ? value : unreadable();

const { shape: connection } = moduleExternalConnectionDeclarationSchema;
const serviceId = contract(connection.id);
const serviceName: Read<string> = (value) =>
  contract(connection.name)(words(EXTERNAL_CONNECTION_NAME_MAX_LENGTH)(value));
const servicePurpose: Read<string> = (value) =>
  contract(connection.purpose)(words(EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH)(value));

/** An object with exactly these keys, and any of the optional ones. */
function record(
  value: unknown,
  keys: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    unreadable();
  }
  const present = Object.keys(value);
  if (
    keys.some((key) => !present.includes(key)) ||
    present.some((key) => !keys.includes(key) && !optional.includes(key))
  ) {
    unreadable();
  }
  return value as Readonly<Record<string, unknown>>;
}

function readFormat(value: unknown): typeof MODULE_OFFER_FORMAT {
  return value === MODULE_OFFER_FORMAT ? value : unreadable();
}

const INTRODUCTION_KEYS = ["id", "name", "version"] as const;

function readIntroductionFields(given: Readonly<Record<string, unknown>>): ModuleIntroduction {
  return {
    id: moduleId(given.id),
    name: words(120)(given.name),
    ...(given.description === undefined ? {} : { description: words(500)(given.description) }),
    version: version(given.version),
  };
}

const readIntroduction: Read<ModuleIntroduction> = (value) =>
  readIntroductionFields(record(value, INTRODUCTION_KEYS, ["description"]));

const readAccess: Read<ModuleAccess> = (value) => {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "module") {
    const given = record(value, ["kind", "module", "required"]);
    return { kind, module: moduleId(given.module), required: flag(given.required) };
  }
  if (kind === "service") {
    const given = record(value, ["kind", "service", "name", "purpose"]);
    return {
      kind,
      service: serviceId(given.service),
      name: serviceName(given.name),
      purpose: servicePurpose(given.purpose),
    };
  }
  return {
    kind: oneOf(["files", "names", "accounts", "sign-up", "screens"])(record(value, ["kind"]).kind),
  };
};

const readPermission: Read<ModulePermission> = (value) => {
  const given = record(value, [
    "id",
    "baseline",
    "description",
    "scopes",
    "implies",
    "relationshipGrantable",
  ]);
  return {
    id: permission(given.id),
    baseline: oneOf(["public", "authenticated", "restricted"])(given.baseline),
    description: words(240)(given.description),
    scopes: listOf(contract(scopeTypeIdSchema))(given.scopes),
    implies: listOf(permission)(given.implies),
    relationshipGrantable: flag(given.relationshipGrantable),
  };
};

const readPeople: Read<ModulePeopleStatement> = (value) => {
  const given = record(value, ["content", "data", "externalConnections"]);
  return {
    content: listOf(part(moduleContentDeclarationSchema))(given.content),
    data: part(moduleDataDeclarationSchema)(given.data),
    externalConnections: listOf(part(moduleExternalRecipientDeclarationSchema))(
      given.externalConnections,
    ),
  };
};

const readDescription: Read<ModuleDescription> = (value) => {
  const given = record(
    value,
    [...INTRODUCTION_KEYS, "target", "platform", "access", "permissions"],
    ["description", "icon", "people"],
  );
  return {
    ...readIntroductionFields(given),
    target: matching(TARGET)(given.target),
    platform: contract(semanticVersionRangeSchema)(given.platform),
    ...(given.icon === undefined ? {} : { icon: icon(given.icon) }),
    access: listOf(readAccess)(given.access),
    permissions: listOf(readPermission)(given.permissions),
    ...(given.people === undefined ? {} : { people: readPeople(given.people) }),
  };
};

const readOffer: Read<ModuleOffer> = (value) => {
  const given = record(value, [
    "format",
    "module",
    "repository",
    "sha256",
    "prerelease",
    "replaces",
    "migrations",
    "returns",
  ]);
  return {
    format: readFormat(given.format),
    module: readDescription(given.module),
    repository: matching(REPOSITORY)(given.repository),
    sha256: matching(DIGEST)(given.sha256),
    prerelease: flag(given.prerelease),
    replaces: nullable(version)(given.replaces),
    migrations: listOf((entry) => {
      const migration = record(entry, ["id", "sha256"]);
      return {
        id: matching(MIGRATION)(migration.id),
        sha256: matching(DIGEST)(migration.sha256),
      };
    })(given.migrations),
    returns: listOf(permission)(given.returns),
  };
};

const readFinding: Read<ModuleFinding> = (value) => {
  const state = (value as { readonly state?: unknown } | null)?.state;
  if (state === "ready") {
    const given = record(value, ["state", "digest", "offer"]);
    return { state, digest: matching(DIGEST)(given.digest), offer: readOffer(given.offer) };
  }
  if (state === "needs-platform") {
    return { state, module: readIntroduction(record(value, ["state", "module"]).module) };
  }
  if (state === "needs-module") {
    return { state, module: readDescription(record(value, ["state", "module"]).module) };
  }
  return unreadable();
};

function readDocument<T>(text: string, read: Read<T>): T | undefined {
  try {
    return text.length > MODULE_FINDINGS_MAX_BYTES ? undefined : read(JSON.parse(text));
  } catch (error) {
    if (error instanceof Unreadable || error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}

/** An offer's own bytes; `undefined` when they are not a whole, valid offer. */
export function parseModuleOffer(text: string): ModuleOffer | undefined {
  return readDocument(text, readOffer);
}

/** What the last look found; `undefined` when the document is not whole and valid, or names a module
 * twice. */
export function parseModuleFindings(text: string): ModuleFindings | undefined {
  return readDocument(text, (value) => {
    const given = record(value, ["format", "lookedAt", "completeAt", "modules"]);
    const modules = listOf(readFinding)(given.modules);
    return new Set(modules.map(findingModuleId)).size === modules.length
      ? {
          format: readFormat(given.format),
          lookedAt: matching(INSTANT)(given.lookedAt),
          completeAt: nullable(matching(INSTANT))(given.completeAt),
          modules,
        }
      : unreadable();
  });
}

export function findingModuleId(finding: ModuleFinding): string {
  return finding.state === "ready" ? finding.offer.module.id : finding.module.id;
}

/** What became of one request; `undefined` when the document is not whole and valid. */
export function parseModuleRequestStatus(text: string): ModuleRequestStatus | undefined {
  return readDocument(text, (value) => {
    const given = record(value, [
      "format",
      "verb",
      "module",
      "state",
      "step",
      "reason",
      "blockedBy",
      "at",
    ]);
    return {
      format: readFormat(given.format),
      verb: oneOf(MODULE_REQUEST_VERBS)(given.verb),
      module: nullable(moduleId)(given.module),
      state: oneOf(MODULE_REQUEST_STATES)(given.state),
      step: nullable(oneOf(MODULE_REQUEST_STEPS))(given.step),
      reason: nullable(oneOf(MODULE_REQUEST_REASONS))(given.reason),
      blockedBy: nullable(moduleId)(given.blockedBy),
      at: matching(INSTANT)(given.at),
    };
  });
}

/** What introduces a module in a manifest this platform doesn't read yet, held to the same rules;
 * `undefined` when it doesn't state them. */
export function introduceLaterManifest(
  manifest: Readonly<Record<string, unknown>>,
): ModuleIntroduction | undefined {
  try {
    return readIntroductionFields(manifest);
  } catch (error) {
    if (error instanceof Unreadable) {
      return undefined;
    }
    throw error;
  }
}
