import { isModuleNavigationIcon, type ModuleNavigationIcon } from "@ekklesia/contracts";
import {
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
  requestId,
  unreadable,
  version,
  words,
} from "../host/told-document.js";
import type { ModuleAccess } from "../modules/module-offer.js";

/**
 * What this server found when it looked for a newer version of the platform, what it prepared, and what it
 * was asked to do with it (ADR 0152 §2, §3, §11). `deploy/ekklesia-install` writes it, as root, and the
 * Dashboard's API reads it.
 *
 * An **offer** is one release, verified, built and checked for this installation as it is now, before anyone
 * is asked about it. It says what becomes of each installed module with it, too: which one is updated along, and
 * which one has no version that fits (ADR 0176). The installer keeps the offer's own bytes, and their SHA-256 is
 * what the owner approves: the migrations included, and nothing else. Right before the update starts, the installer
 * makes the offer again, and starts only when it is still that one.
 *
 * **Strict,** as what is told of modules is. Nothing here holds a path, a log, or a cause. Only what a module's
 * newer version says of itself is read less strictly (`OfferedModule`): the new release wrote that.
 */
export const PLATFORM_UPDATE_FORMAT = 1;
export const PLATFORM_UPDATE_MAX_BYTES = 256 * 1024;

/**
 * - `current`: the last look found nothing newer that this installation can go to;
 * - `available`: a newer version exists, and nothing more is promised;
 * - `preparing`: it is being verified, built and checked, beside the version that runs;
 * - `ready`: it is verified and built, and every check passed;
 * - `blocked`: something has to be done first, and `blockedBy` says what.
 */
export const PLATFORM_UPDATE_STATES = Object.freeze([
  "current",
  "available",
  "preparing",
  "ready",
  "blocked",
] as const);

/**
 * What stands in the way of an update, or why one that was planned didn't start. Each has plain words in the
 * Dashboard; the server's own log has the rest.
 *
 * - `MODULE`: the new version accepts neither an installed module nor the installation without it (`modules`);
 * - `NO_SPACE`: the server's disk is too full for the image, the restore point or the copy;
 * - `NO_BACKUPS`: backups aren't set up;
 * - `BACKUP`: the backup place doesn't answer, or the last backup isn't a good one;
 * - `UNFINISHED`: a restore, a move, or a replacement of keys isn't finished;
 * - `ELSEWHERE`: another server is in charge of this installation;
 * - `NOT_WELL`: Doctor finds something wrong now;
 * - `ATTENDED`: this version needs a person at the server;
 * - `FAILED`: anything else.
 *
 * And of a planned update alone:
 *
 * - `CHANGED`: what the owner approved isn't what there is any more, so it is prepared again;
 * - `BUSY`: something else was in the way, or it was still being checked, until its time was over;
 * - `OFF`: the server was off, or not ready, until then.
 */
export const PLATFORM_UPDATE_REASONS = Object.freeze([
  "MODULE",
  "NO_SPACE",
  "NO_BACKUPS",
  "BACKUP",
  "UNFINISHED",
  "ELSEWHERE",
  "NOT_WELL",
  "ATTENDED",
  "CHANGED",
  "BUSY",
  "OFF",
  "FAILED",
] as const);

/** Where an update that is being made stands. */
export const PLATFORM_UPDATE_STEPS = Object.freeze([
  "backing-up",
  "copying",
  "trying",
  "finishing",
  "undoing",
  "stuck",
] as const);

/**
 * How an update ended, or didn't begin (ADR 0152 §13):
 *
 * - `installed`: it was decided, and every finishing step is done;
 * - `undone`: it didn't work, and the version before was checked and runs;
 * - `missed`: it didn't run, and nothing was stopped.
 */
export const PLATFORM_UPDATE_RESULTS = Object.freeze(["installed", "undone", "missed"] as const);

/** Why an update was undone: `update_because` in the installer. */
export const PLATFORM_UPDATE_UNDONE_REASONS = Object.freeze([
  "BACKUP",
  "COPY",
  "MIGRATIONS",
  "NOT_STARTED",
  "NOT_WELL",
  "TIME",
  "STOPPED",
  "INTERRUPTED",
  "FAILED",
] as const);

export type PlatformUpdateStateName = (typeof PLATFORM_UPDATE_STATES)[number];
export type PlatformUpdateReason = (typeof PLATFORM_UPDATE_REASONS)[number];
export type PlatformUpdateStep = (typeof PLATFORM_UPDATE_STEPS)[number];
export type PlatformUpdateResult = (typeof PLATFORM_UPDATE_RESULTS)[number];
export type PlatformUpdateUndoneReason = (typeof PLATFORM_UPDATE_UNDONE_REASONS)[number];

/** One release, exactly: its version, its commit, and the SHA-256 of its signed manifest. */
export interface PlatformRelease {
  readonly version: string;
  readonly revision: string;
  readonly manifest: string;
}

/** What a module's newer version can do: a kind of `ModuleAccess`, or one that this version of the platform has no
 * words for, `other`. */
export type OfferedAccess = ModuleAccess | { readonly kind: "other" };

/**
 * The version of an installed module that comes along. The **new** release's image described it, in its own format of
 * a module's offer (`ModuleOffer`), which may say more than this release's. So what isn't known here isn't refused:
 * that would hide the whole update. It is left out, and an access of an unknown kind is told as one.
 */
export interface OfferedModule {
  readonly name: string;
  readonly icon?: ModuleNavigationIcon;
  readonly version: string;
  /** Where its releases are, a web address. */
  readonly repository: string;
  readonly sha256: string;
  readonly access: readonly OfferedAccess[];
}

/**
 * What becomes of an installed module with the new release (ADR 0176):
 *
 * - `keep`: it stays as it is;
 * - `update`: `to` takes its place;
 * - `without`: it doesn't fit, and has no version that does, or needs a module that has none. It is taken out, as an
 *   owner would (ADR 0143 §8): its data, files and settings stay.
 */
export interface PlatformUpdateModule {
  readonly id: string;
  /** As it is installed. */
  readonly version: string;
  readonly sha256: string;
  readonly change: "keep" | "update" | "without";
  /** Exactly for an `update`. */
  readonly to: OfferedModule | null;
}

export interface PlatformUpdateOffer {
  readonly format: typeof PLATFORM_UPDATE_FORMAT;
  readonly from: PlatformRelease;
  readonly to: PlatformRelease;
  readonly prerelease: boolean;
  /** Every image it runs: the platform's own, as it was built here, and those it names by digest. */
  readonly images: readonly string[];
  /** Every installed module, its package, and what becomes of it. */
  readonly modules: readonly PlatformUpdateModule[];
  /** The migrations it applies: the platform's own, and those of the modules that are updated along. */
  readonly migrations: readonly OfferedMigration[];
}

export interface PlatformUpdateBlock {
  readonly reason: PlatformUpdateReason;
  /** The modules in the way, for `MODULE`. */
  readonly modules: readonly string[];
}

export interface PlannedPlatformUpdate {
  readonly id: string;
  readonly version: string;
  /** The offer that was approved with it. */
  readonly digest: string;
  readonly at: string;
}

export interface RunningPlatformUpdate {
  readonly version: string;
  readonly step: PlatformUpdateStep;
  readonly since: string;
}

export interface EndedPlatformUpdate {
  /** The plan it was; `null` for one made at a terminal. */
  readonly id: string | null;
  readonly version: string;
  readonly result: PlatformUpdateResult;
  readonly reason: PlatformUpdateReason | PlatformUpdateUndoneReason | null;
  /** The modules that it was undone over, by id: they didn't start with it, or their data couldn't be changed for it. The
   * next one to the same release doesn't try the same versions of them again. */
  readonly modules: readonly string[];
  readonly at: string;
}

/**
 * How each update that an owner asked for ended, for the security audit:
 *
 * - `installed`, `undone`, `missed`: as above;
 * - `cancelled`: an owner cancelled it before it began;
 * - `refused`: the server didn't plan it.
 */
export const PLATFORM_UPDATE_ENDS = Object.freeze([
  ...PLATFORM_UPDATE_RESULTS,
  "cancelled",
  "refused",
] as const);

export type PlatformUpdateEndResult = (typeof PLATFORM_UPDATE_ENDS)[number];

export interface PlatformUpdateEnd {
  /** The plan it was, which is the request that made it. */
  readonly id: string;
  /** `null` for one that was refused. */
  readonly version: string | null;
  readonly result: PlatformUpdateEndResult;
  readonly reason:
    | PlatformUpdateReason
    | PlatformUpdateUndoneReason
    | PlatformUpdateRequestReason
    | null;
  readonly at: string;
}

export interface OfferedPlatformUpdate {
  readonly digest: string;
  readonly offer: PlatformUpdateOffer;
  /** About how many seconds nobody would be answered: an estimate, and no part of what is approved. */
  readonly seconds: number;
  /** Where its releases are, a web address: what is new in it is said there. */
  readonly repository: string;
}

export interface PlatformUpdate {
  readonly format: typeof PLATFORM_UPDATE_FORMAT;
  /** The version that was installed when this was told. */
  readonly installed: string;
  /** The last look, and the last one that could ask for releases: the same when it went well. */
  readonly lookedAt: string | null;
  readonly completeAt: string | null;
  readonly state: PlatformUpdateStateName;
  /** The version this is about; `null` when there is nothing newer. */
  readonly version: string | null;
  readonly blockedBy: readonly PlatformUpdateBlock[];
  /** Exactly while it is `ready`: with every module's update that fits. */
  readonly offer: OfferedPlatformUpdate | null;
  /** The same release with every module as it is, when `offer` brings updates along and each module also fits as it is. */
  readonly only: OfferedPlatformUpdate | null;
  readonly plan: PlannedPlatformUpdate | null;
  readonly running: RunningPlatformUpdate | null;
  /** The last one that ended, or didn't begin. */
  readonly last: EndedPlatformUpdate | null;
  /** Every one that was asked for and has ended, the oldest first, until the server is told that the audit has
   * it (`PlatformUpdateRequests.recorded`). Of very many, the oldest: the others are told once those are gone. */
  readonly ended: readonly PlatformUpdateEnd[];
}

// --- What is asked ------------------------------------------------------------------------------

export const PLATFORM_UPDATE_VERBS = Object.freeze([
  "platform-look",
  "platform-now",
  "platform-at",
  "platform-cancel",
] as const);

/**
 * Why something asked for was not done:
 *
 * - `OFFER_CHANGED`: the offer isn't the current one any more;
 * - `PLANNED`: an update is planned already;
 * - `NOT_PLANNED`: the plan to be cancelled isn't there, or not any more: it has begun, or is over;
 * - `TIME`: the moment isn't within the next 48 hours, or "now" was asked hours ago;
 * - `TOO_SOON`: the last update was undone less than an hour ago;
 * - `BUSY`: an update is under way;
 * - `FAILED`: anything else.
 */
export const PLATFORM_UPDATE_REQUEST_REASONS = Object.freeze([
  "OFFER_CHANGED",
  "PLANNED",
  "NOT_PLANNED",
  "TIME",
  "TOO_SOON",
  "BUSY",
  "FAILED",
] as const);

export type PlatformUpdateVerb = (typeof PLATFORM_UPDATE_VERBS)[number];
export type PlatformUpdateRequestReason = (typeof PLATFORM_UPDATE_REQUEST_REASONS)[number];

/** What became of one request. The server states every state but `waiting`. `done` means that an update is
 * planned, not that it was made: that is `PlatformUpdate`'s to say. */
export interface PlatformUpdateRequestStatus {
  readonly format: typeof PLATFORM_UPDATE_FORMAT;
  readonly verb: PlatformUpdateVerb;
  readonly state: "waiting" | "working" | "done" | "failed";
  readonly reason: PlatformUpdateRequestReason | null;
  readonly at: string;
}

// --- Reading ------------------------------------------------------------------------------------

/** An image by its digest, or one that was built here by its id. */
const IMAGE = /^(?:[a-z0-9][A-Za-z0-9._:/-]{0,200}@)?sha256:[0-9a-f]{64}$/u;

/** Where an installation's releases come from, as the installer takes it (`RELEASE_REPOSITORY`). */
const REPOSITORY = /^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?:\/[A-Za-z0-9._-]{1,100}){1,4}$/u;

const whole: Read<number> = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : unreadable();
const none: Read<null> = (value) => (value === null ? null : unreadable());
const refusal = oneOf(PLATFORM_UPDATE_REQUEST_REASONS);
/** Why each that was planned ended as it did. */
const WHY = {
  cancelled: none,
  installed: none,
  missed: oneOf(PLATFORM_UPDATE_REASONS),
  undone: oneOf(PLATFORM_UPDATE_UNDONE_REASONS),
} as const;

const readFormat: Read<typeof PLATFORM_UPDATE_FORMAT> = (value) =>
  value === PLATFORM_UPDATE_FORMAT ? value : unreadable();

const readRelease: Read<PlatformRelease> = (value) => {
  const given = record(value, ["version", "revision", "manifest"]);
  return {
    version: version(given.version),
    revision: matching(/^[0-9a-f]{40}$/u)(given.revision),
    manifest: digest(given.manifest),
  };
};

/** What of an object is known here, whatever else is in it. */
function fields(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : unreadable();
}

const readAccess: Read<OfferedAccess> = (value) => {
  const { kind, module, required } = fields(value);
  switch (kind) {
    case "files":
    case "names":
    case "accounts":
    case "sign-up":
    case "screens":
      return { kind };
    case "module":
      return { kind, module: moduleId(module), required: flag(required) };
    default:
      return typeof kind === "string" ? { kind: "other" } : unreadable();
  }
};

const readOffered: Read<OfferedModule & { readonly id: string }> = (value) => {
  const given = fields(value);
  const module = fields(given.module);
  return {
    id: moduleId(module.id),
    name: words(120)(module.name),
    ...(isModuleNavigationIcon(module.icon) ? { icon: module.icon } : {}),
    version: version(module.version),
    repository: matching(REPOSITORY)(given.repository),
    sha256: digest(given.sha256),
    access: listOf(readAccess)(module.access),
  };
};

const readModule: Read<PlatformUpdateModule> = (value) => {
  const given = record(value, ["id", "version", "sha256", "change", "to"]);
  const change = oneOf(["keep", "update", "without"])(given.change);
  const offered = nullable(readOffered)(given.to);
  if ((change === "update") !== (offered !== null) || (offered?.id ?? given.id) !== given.id) {
    unreadable();
  }
  const { id: _id, ...to } = offered ?? { id: undefined };
  return {
    id: moduleId(given.id),
    version: version(given.version),
    sha256: digest(given.sha256),
    change,
    to: offered === null ? null : (to as OfferedModule),
  };
};

const readOffer: Read<PlatformUpdateOffer> = (value) => {
  const given = record(value, [
    "format",
    "from",
    "to",
    "prerelease",
    "images",
    "modules",
    "migrations",
  ]);
  return {
    format: readFormat(given.format),
    from: readRelease(given.from),
    to: readRelease(given.to),
    prerelease: flag(given.prerelease),
    images: listOf(matching(IMAGE))(given.images),
    modules: listOf(readModule)(given.modules),
    migrations: listOf(offeredMigration)(given.migrations),
  };
};

const readOfferedUpdate: Read<OfferedPlatformUpdate> = (value) => {
  const given = record(value, ["digest", "offer", "seconds", "repository"]);
  return {
    digest: digest(given.digest),
    offer: readOffer(given.offer),
    repository: matching(REPOSITORY)(given.repository),
    seconds: whole(given.seconds),
  };
};

const readBlock: Read<PlatformUpdateBlock> = (value) => {
  const given = record(value, ["reason", "modules"]);
  return {
    reason: oneOf(PLATFORM_UPDATE_REASONS)(given.reason),
    modules: listOf(moduleId)(given.modules),
  };
};

const readPlan: Read<PlannedPlatformUpdate> = (value) => {
  const given = record(value, ["id", "version", "digest", "at"]);
  return {
    id: requestId(given.id),
    version: version(given.version),
    digest: digest(given.digest),
    at: instant(given.at),
  };
};

const readRunning: Read<RunningPlatformUpdate> = (value) => {
  const given = record(value, ["version", "step", "since"]);
  return {
    version: version(given.version),
    step: oneOf(PLATFORM_UPDATE_STEPS)(given.step),
    since: instant(given.since),
  };
};

const readEnded: Read<EndedPlatformUpdate> = (value) => {
  const given = record(value, ["id", "version", "result", "reason", "modules", "at"]);
  const result = oneOf(PLATFORM_UPDATE_RESULTS)(given.result);
  const modules = listOf(moduleId)(given.modules);
  if (modules.length > 0 && result !== "undone") {
    unreadable();
  }
  return {
    id: nullable(requestId)(given.id),
    version: version(given.version),
    result,
    reason: WHY[result](given.reason),
    modules,
    at: instant(given.at),
  };
};

const readEnd: Read<PlatformUpdateEnd> = (value) => {
  const given = record(value, ["id", "version", "result", "reason", "at"]);
  const result = oneOf(PLATFORM_UPDATE_ENDS)(given.result);
  return {
    id: requestId(given.id),
    version: result === "refused" ? none(given.version) : version(given.version),
    result,
    reason: result === "refused" ? refusal(given.reason) : WHY[result](given.reason),
    at: instant(given.at),
  };
};

/** Whether `only` is the release that `all` goes to, with every module as it is, while `all` updates one and leaves
 * none behind. */
function isOnly(only: PlatformUpdateOffer, all: PlatformUpdateOffer): boolean {
  return (
    only.to.version === all.to.version &&
    only.modules.every(({ change }) => change === "keep") &&
    all.modules.some(({ change }) => change === "update") &&
    all.modules.every(({ change }) => change !== "without")
  );
}

/** What this server tells of updating the platform; `undefined` when the document isn't whole and valid, or
 * contradicts itself. */
export function parsePlatformUpdate(text: string): PlatformUpdate | undefined {
  return readDocument(text, PLATFORM_UPDATE_MAX_BYTES, (value) => {
    const given = record(value, [
      "format",
      "installed",
      "lookedAt",
      "completeAt",
      "state",
      "version",
      "blockedBy",
      "offer",
      "only",
      "plan",
      "running",
      "last",
      "ended",
    ]);
    const state = oneOf(PLATFORM_UPDATE_STATES)(given.state);
    const found = nullable(version)(given.version);
    const blockedBy = listOf(readBlock)(given.blockedBy);
    const offer = nullable(readOfferedUpdate)(given.offer);
    const only = nullable(readOfferedUpdate)(given.only);
    if (
      (state === "current") !== (found === null) ||
      (state === "ready") !== (offer !== null) ||
      (state === "blocked") !== blockedBy.length > 0 ||
      (offer !== null && offer.offer.to.version !== found) ||
      (only !== null && (offer === null || !isOnly(only.offer, offer.offer)))
    ) {
      unreadable();
    }
    return {
      format: readFormat(given.format),
      installed: version(given.installed),
      lookedAt: nullable(instant)(given.lookedAt),
      completeAt: nullable(instant)(given.completeAt),
      state,
      version: found,
      blockedBy,
      offer,
      only,
      plan: nullable(readPlan)(given.plan),
      running: nullable(readRunning)(given.running),
      last: nullable(readEnded)(given.last),
      ended: listOf(readEnd)(given.ended),
    };
  });
}

/** What became of one request; `undefined` when the document isn't whole and valid. */
export function parsePlatformUpdateRequestStatus(
  text: string,
): PlatformUpdateRequestStatus | undefined {
  return readDocument(text, PLATFORM_UPDATE_MAX_BYTES, (value) => {
    const given = record(value, ["format", "verb", "state", "reason", "at"]);
    return {
      format: readFormat(given.format),
      verb: oneOf(PLATFORM_UPDATE_VERBS)(given.verb),
      state: oneOf(["working", "done", "failed"])(given.state),
      reason: nullable(refusal)(given.reason),
      at: instant(given.at),
    };
  });
}
