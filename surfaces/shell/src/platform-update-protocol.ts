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

/**
 * How Settings → System reads which newer version of the platform there is and asks the server to update to
 * it, and what every open Dashboard asks about the server (ADR 0152; the routes are
 * `apps/api/src/platform-update-routes.ts` and `apps/api/src/server-notice-routes.ts`).
 *
 * Every answer is parsed strictly, except that a step or a reason this page doesn't know is still an answer,
 * which has words for "anything else": a page that is open meanwhile may ask a newer version.
 */

export const PLATFORM_UPDATE_PATH = "/api/v1/platform-update";
export const SERVER_NOTICE_PATH = "/api/v1/server-notice";

export interface PlatformUpdateOffer {
  /** What an owner approves: exactly this offer. */
  readonly digest: string;
  readonly migrations: number;
  /** About how many seconds the Dashboard would be away. */
  readonly seconds: number;
  /** Where its releases are, a web address. */
  readonly repository: string;
}

export type PlatformUpdateResult = "installed" | "undone" | "missed";

/** One update, once it ended, or didn't begin. */
export interface PastPlatformUpdate {
  readonly from: string;
  readonly to: string;
  readonly at: string;
  readonly result: PlatformUpdateResult;
  readonly reason: string | null;
}

export interface PlatformUpdateView {
  /** Whether this server can be updated from here at all. */
  readonly available: boolean;
  readonly installed: string | null;
  /** The last look, and the last one that could ask for releases; `null` before the first. */
  readonly lookedAt: string | null;
  readonly completeAt: string | null;
  readonly state: "current" | "available" | "preparing" | "ready" | "blocked";
  /** The newer version it is about. */
  readonly version: string | null;
  readonly blockedBy: readonly {
    readonly reason: string;
    readonly modules: readonly NamedModule[];
  }[];
  readonly offer: PlatformUpdateOffer | null;
  readonly plan: { readonly id: string; readonly version: string; readonly at: string } | null;
  readonly running: {
    readonly version: string;
    readonly step: string;
    readonly since: string;
  } | null;
  readonly last: {
    readonly version: string;
    readonly result: PlatformUpdateResult;
    readonly reason: string | null;
    readonly at: string;
  } | null;
  /** The newest first. */
  readonly history: readonly PastPlatformUpdate[];
  /** The proxy from before the last update still runs. */
  readonly oldProxy: boolean;
  /** How many others have the Dashboard open. */
  readonly others: number;
}

/** Where something that was asked of the server stands. */
export interface PlatformUpdateRequest {
  readonly state: "waiting" | "working" | "done" | "failed";
  readonly reason: string | null;
}

/** What every open Dashboard is told. */
export interface ServerNotice {
  /** It goes away in so many seconds, for about so many, when that is known. */
  readonly away: { readonly inSeconds: number; readonly seconds: number | null } | null;
  /** Another one: the server has another Dashboard than this page. */
  readonly dashboard: string;
}

const RESULTS = ["installed", "undone", "missed"] as const;

function parseOffer(value: unknown): PlatformUpdateOffer {
  const given = exact(value, ["digest", "migrations", "repository", "seconds"]);
  return Object.freeze({
    digest: text(given.digest),
    migrations: count(given.migrations),
    repository: webAddress(given.repository),
    seconds: count(given.seconds),
  });
}

function parsePast(value: unknown): PastPlatformUpdate {
  const given = exact(value, ["at", "from", "reason", "result", "to"]);
  return Object.freeze({
    at: time(given.at),
    from: text(given.from),
    reason: orNull(text, given.reason),
    result: oneOf(RESULTS, given.result),
    to: text(given.to),
  });
}

export function parsePlatformUpdate(value: unknown): PlatformUpdateView {
  const given = exact(value, [
    "available",
    "blockedBy",
    "completeAt",
    "history",
    "installed",
    "last",
    "lookedAt",
    "offer",
    "oldProxy",
    "others",
    "plan",
    "running",
    "state",
    "version",
  ]);
  const view: PlatformUpdateView = {
    available: flag(given.available),
    blockedBy: list((entry) => {
      const { modules, reason } = exact(entry, ["modules", "reason"]);
      return Object.freeze({ modules: list(parseNamed, modules), reason: text(reason) });
    }, given.blockedBy),
    completeAt: orNull(time, given.completeAt),
    history: list(parsePast, given.history),
    installed: orNull(text, given.installed),
    last: orNull((entry) => {
      const last = exact(entry, ["at", "reason", "result", "version"]);
      return Object.freeze({
        at: time(last.at),
        reason: orNull(text, last.reason),
        result: oneOf(RESULTS, last.result),
        version: text(last.version),
      });
    }, given.last),
    lookedAt: orNull(time, given.lookedAt),
    offer: orNull(parseOffer, given.offer),
    oldProxy: flag(given.oldProxy),
    others: count(given.others),
    plan: orNull((entry) => {
      const plan = exact(entry, ["at", "id", "version"]);
      return Object.freeze({
        at: time(plan.at),
        id: text(plan.id),
        version: text(plan.version),
      });
    }, given.plan),
    running: orNull((entry) => {
      const running = exact(entry, ["since", "step", "version"]);
      return Object.freeze({
        since: time(running.since),
        step: text(running.step),
        version: text(running.version),
      });
    }, given.running),
    state: oneOf(["current", "available", "preparing", "ready", "blocked"] as const, given.state),
    version: orNull(text, given.version),
  };
  // Everything newer has a name, and what is ready can be approved.
  if (
    (view.state !== "current" && view.version === null) ||
    (view.state === "ready" && view.offer === null)
  ) {
    throw invalid();
  }
  return Object.freeze(view);
}

export async function readPlatformUpdate(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<PlatformUpdateView> {
  return parsePlatformUpdate(
    await request(config, "GET", PLATFORM_UPDATE_PATH, { kind: "none" }, "no-store", signal),
  );
}

export async function readPlatformUpdateRequest(
  config: EkklesiaHostConfig,
  id: string,
  signal?: AbortSignal,
): Promise<PlatformUpdateRequest> {
  const given = exact(
    await request(
      config,
      "GET",
      `${PLATFORM_UPDATE_PATH}/requests/${encodeURIComponent(id)}`,
      { kind: "none" },
      "no-store",
      signal,
    ),
    ["at", "id", "reason", "state", "verb"],
  );
  return Object.freeze({
    reason: orNull(text, given.reason),
    state: oneOf(["waiting", "working", "done", "failed"] as const, given.state),
  });
}

/** Asks the server, and answers the request's id. */
async function ask(
  config: EkklesiaHostConfig,
  path: string,
  body: Readonly<Record<string, unknown>>,
): Promise<string> {
  const answer = await request(
    config,
    "POST",
    `${PLATFORM_UPDATE_PATH}/${path}`,
    { kind: "json", value: body },
    "no-store",
    undefined,
  );
  return text(exact(answer, ["id"]).id);
}

/** Looks for a newer version now, and gets it ready. */
export function askToLookForUpdate(config: EkklesiaHostConfig): Promise<string> {
  return ask(config, "look", {});
}

/** Updates to what `digest` names, which is what the owner was shown: at a moment, or now, with two minutes for
 * others to finish or without. */
export function askToUpdatePlatform(
  config: EkklesiaHostConfig,
  digest: string,
  when: { readonly at: Date } | { readonly at: null; readonly notice: boolean },
): Promise<string> {
  return ask(config, "plan", {
    at: when.at === null ? null : when.at.toISOString().replace(/\.\d+Z$/u, "Z"),
    digest,
    notice: when.at === null && when.notice,
  });
}

/** Takes the plan back, until it begins. */
export function askToCancelUpdate(config: EkklesiaHostConfig, planId: string): Promise<string> {
  return ask(config, "cancel", { id: planId });
}

export function parseServerNotice(value: unknown): ServerNotice {
  const { away, dashboard } = exact(value, ["away", "dashboard"]);
  return Object.freeze({
    away: orNull((entry) => {
      const { inSeconds, seconds } = exact(entry, ["inSeconds", "seconds"]);
      return Object.freeze({ inSeconds: count(inSeconds), seconds: orNull(count, seconds) });
    }, away),
    dashboard: text(dashboard),
  });
}

/** What this person's open Dashboard has to know about the server. Asking says that it is open. */
export async function readServerNotice(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<ServerNotice> {
  return parseServerNotice(
    await request(config, "GET", SERVER_NOTICE_PATH, { kind: "none" }, "no-store", signal),
  );
}
