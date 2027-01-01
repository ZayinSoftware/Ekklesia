import {
  EXTERNAL_CONNECTION_NAME_MAX_LENGTH,
  EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH,
  isClassifiedManifest,
  isModuleNavigationIcon,
  type ModuleManifest,
  type ModuleNavigationIcon,
  moduleExternalConnectionDeclarationSchema,
  moduleManifestNavigation,
  namespaceOwnerOf,
  permissionIdSchema,
  scopeTypeIdSchema,
  semanticVersionRangeSchema,
} from "@ekklesia/contracts";
import {
  contract,
  digest,
  flag,
  instant,
  listOf,
  matching,
  moduleId,
  nullable,
  type OfferedMigration,
  offeredMigration,
  oneOf,
  type Read,
  readDocument,
  record,
  Unreadable,
  unreadable,
  version,
  words,
} from "../host/told-document.js";
import type { ReadonlyModuleManifest } from "./discovery.js";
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
/** Far more than the catalog's modules need; anything larger is refused unread. */
export const MODULE_FINDINGS_MAX_BYTES = 256 * 1024;

/** What introduces a module to a person. Every manifest version states these fields alike. */
export interface ModuleIntroduction {
  readonly id: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly version: string;
}

/**
 * What a module can do, as fixed kinds the Dashboard has plain words for (ADR 0143 §9). They come from
 * the manifest by `moduleAccess` alone; the module writes none of the words, but a service's. Whatever a
 * module newly can do is a kind here: a platform that is to be updated has no words for a kind that came
 * after it, and takes no version of a module along that asks for one (`module_access_known` in
 * `deploy/ekklesia-install`, which knows each of these forms, too).
 *
 * - `files`: it keeps files (the manifest declares storage buckets);
 * - `names`: it reads people's names (`account.displayNames`, ADR 0075);
 * - `accounts`: it is told when an account changes (`account.events`, ADR 0085);
 * - `sign-up`: it adds a step after someone signs up (`account.postRegistrationSteps`, ADR 0075 §6);
 * - `screens`: it shows its own page on a paired screen (`entrypoints.display`);
 * - `module`: it works with another module; `required` when it can't be installed without it;
 * - `service`: it talks to a service outside (`externalConnections`). The name and the purpose are the
 *   module's own statement, which nothing here checks or enforces.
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
  readonly migrations: readonly OfferedMigration[];
  /** The permissions given back with it: those that were active when it was removed here (ADR 0143 §8).
   * Each works again as far as it still declares it; any other suspended one waits for review. */
  readonly returns: readonly string[];
  /** Only when the owner can go back to the version it replaces afterwards (ADR 0143 §7): it applies no migration,
   * and says that the version before can work with whatever it stores (`dataReadableBy`). */
  readonly back?: true;
}

/**
 * Going back to the version that an update replaced (ADR 0143 §7), as what the owner approves: that version, which
 * is kept on the server as it was installed, in the place of the one that is there now.
 */
export interface ModuleBackOffer {
  readonly format: typeof MODULE_OFFER_FORMAT;
  readonly module: string;
  readonly version: string;
  readonly replaces: string;
  /** When it was replaced. */
  readonly until: string;
  readonly repository: string;
  /** Its package's SHA-256. */
  readonly sha256: string;
  /** What it declares: who can use it once it is back follows from it. */
  readonly permissions: readonly ModulePermission[];
  /** The permissions given back with it: those that were active when it was replaced (ADR 0143 §8). */
  readonly returns: readonly string[];
}

/** `digest` is the SHA-256 of the offer's kept bytes, as an update's is. */
export interface ModuleBack {
  readonly digest: string;
  readonly offer: ModuleBackOffer;
}

/**
 * What a look found for one module:
 *
 * - `ready`: it can be installed, or updated, now; `digest` is the SHA-256 of the offer's kept bytes;
 * - `needs-platform`: its newest release needs a newer platform, and no other one suits;
 * - `needs-release`: its releases were all made for older platforms, so it needs one for this platform;
 * - `needs-module`: it needs another module, or another version of one, first.
 *
 * A module with nothing to say, such as an installed one that is current, isn't listed.
 */
export type ModuleFinding =
  | { readonly state: "ready"; readonly digest: string; readonly offer: ModuleOffer }
  | {
      readonly state: "needs-platform" | "needs-release";
      readonly module: ModuleIntroduction;
    }
  | { readonly state: "needs-module"; readonly module: ModuleDescription };

/**
 * A module that an update of the platform left behind, since none of its versions suited the new one
 * (ADR 0176): it isn't installed, and its data waits for a version that suits. In the version it had.
 */
export interface LeftModule extends ModuleIntroduction {
  readonly icon?: ModuleNavigationIcon;
}

export interface ModuleFindings {
  readonly format: typeof MODULE_OFFER_FORMAT;
  /** The last look, and the last one that could ask about every module: the same when it went well.
   * `null` before the first. */
  readonly lookedAt: string | null;
  readonly completeAt: string | null;
  readonly modules: readonly ModuleFinding[];
  /** The installed modules whose version before can be gone back to. */
  readonly back: readonly ModuleBack[];
  readonly left: readonly LeftModule[];
}

export const MODULE_REQUEST_VERBS = Object.freeze([
  "look",
  "install",
  "update",
  "back",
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
  if ("externalConnections" in manifest) {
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
  return {
    ...introduceModule(manifest),
    target,
    platform: manifest.compatibility.platform,
    ...(icon === undefined ? {} : { icon }),
    access: moduleAccess(manifest),
    permissions: modulePermissions(manifest),
  };
}

// --- Reading ------------------------------------------------------------------------------------

const TARGET = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const REPOSITORY = /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/u;

const permission = contract(permissionIdSchema);
const icon: Read<ModuleNavigationIcon> = (value) =>
  isModuleNavigationIcon(value) ? value : unreadable();

const { shape: connection } = moduleExternalConnectionDeclarationSchema;
const serviceId = contract(connection.id);
const serviceName: Read<string> = (value) =>
  contract(connection.name)(words(EXTERNAL_CONNECTION_NAME_MAX_LENGTH)(value));
const servicePurpose: Read<string> = (value) =>
  contract(connection.purpose)(words(EXTERNAL_CONNECTION_PURPOSE_MAX_LENGTH)(value));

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

const readLeft: Read<LeftModule> = (value) => {
  const given = record(value, INTRODUCTION_KEYS, ["description", "icon"]);
  return {
    ...readIntroductionFields(given),
    // It was made for an older platform, and may have an icon this one can't draw.
    ...(isModuleNavigationIcon(given.icon) ? { icon: given.icon } : {}),
  };
};

/** Strict, whoever wrote it: what a module asks for is told as it is, or its offer isn't (ADR 0143 §9). */
export const readAccess: Read<ModuleAccess> = (value) => {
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

const readDescription: Read<ModuleDescription> = (value) => {
  const given = record(
    value,
    [...INTRODUCTION_KEYS, "target", "platform", "access", "permissions"],
    ["description", "icon"],
  );
  return {
    ...readIntroductionFields(given),
    target: matching(TARGET)(given.target),
    platform: contract(semanticVersionRangeSchema)(given.platform),
    ...(given.icon === undefined ? {} : { icon: icon(given.icon) }),
    access: listOf(readAccess)(given.access),
    permissions: listOf(readPermission)(given.permissions),
  };
};

const readOffer: Read<ModuleOffer> = (value) => {
  const given = record(
    value,
    ["format", "module", "repository", "sha256", "prerelease", "replaces", "migrations", "returns"],
    ["back"],
  );
  return {
    format: readFormat(given.format),
    module: readDescription(given.module),
    repository: matching(REPOSITORY)(given.repository),
    sha256: digest(given.sha256),
    prerelease: flag(given.prerelease),
    replaces: nullable(version)(given.replaces),
    migrations: listOf(offeredMigration)(given.migrations),
    returns: listOf(permission)(given.returns),
    ...(given.back === undefined ? {} : { back: given.back === true ? true : unreadable() }),
  };
};

const readBack: Read<ModuleBack> = (value) => {
  const given = record(value, ["digest", "offer"]);
  const offer = record(given.offer, [
    "format",
    "module",
    "version",
    "replaces",
    "until",
    "repository",
    "sha256",
    "permissions",
    "returns",
  ]);
  return {
    digest: digest(given.digest),
    offer: {
      format: readFormat(offer.format),
      module: moduleId(offer.module),
      version: version(offer.version),
      replaces: version(offer.replaces),
      until: instant(offer.until),
      repository: matching(REPOSITORY)(offer.repository),
      sha256: digest(offer.sha256),
      permissions: listOf(readPermission)(offer.permissions),
      returns: listOf(permission)(offer.returns),
    },
  };
};

const readFinding: Read<ModuleFinding> = (value) => {
  const state = (value as { readonly state?: unknown } | null)?.state;
  if (state === "ready") {
    const given = record(value, ["state", "digest", "offer"]);
    return { state, digest: digest(given.digest), offer: readOffer(given.offer) };
  }
  if (state === "needs-platform" || state === "needs-release") {
    return { state, module: readIntroduction(record(value, ["state", "module"]).module) };
  }
  if (state === "needs-module") {
    return { state, module: readDescription(record(value, ["state", "module"]).module) };
  }
  return unreadable();
};

/** An offer's own bytes; `undefined` when they are not a whole, valid offer. */
export function parseModuleOffer(text: string): ModuleOffer | undefined {
  return readDocument(text, MODULE_FINDINGS_MAX_BYTES, readOffer);
}

const eachOnce = (ids: readonly string[]): boolean => new Set(ids).size === ids.length;

/** What the last look found; `undefined` when the document is not whole and valid, or names a module
 * twice. An installer from before modules could be left behind, or gone back to, doesn't say that none is. */
export function parseModuleFindings(text: string): ModuleFindings | undefined {
  return readDocument(text, MODULE_FINDINGS_MAX_BYTES, (value) => {
    const given = record(value, ["format", "lookedAt", "completeAt", "modules"], ["back", "left"]);
    const modules = listOf(readFinding)(given.modules);
    const back = given.back === undefined ? [] : listOf(readBack)(given.back);
    const left = given.left === undefined ? [] : listOf(readLeft)(given.left);
    return eachOnce(modules.map(findingModuleId)) &&
      eachOnce(back.map(({ offer }) => offer.module)) &&
      eachOnce(left.map(({ id }) => id))
      ? {
          format: readFormat(given.format),
          lookedAt: nullable(instant)(given.lookedAt),
          completeAt: nullable(instant)(given.completeAt),
          modules,
          back,
          left,
        }
      : unreadable();
  });
}

export function findingModuleId(finding: ModuleFinding): string {
  return finding.state === "ready" ? finding.offer.module.id : finding.module.id;
}

/** What became of one request; `undefined` when the document is not whole and valid. */
export function parseModuleRequestStatus(text: string): ModuleRequestStatus | undefined {
  return readDocument(text, MODULE_FINDINGS_MAX_BYTES, (value) => {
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
      at: instant(given.at),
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
