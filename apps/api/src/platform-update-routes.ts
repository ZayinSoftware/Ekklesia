import type { EkklesiaUserId } from "@ekklesia/contracts";
import { type SecurityAuditRecordInput, securityAuditContextFields } from "@ekklesia/core/audit";
import type { AuthorizationPlatformOwnerPort } from "@ekklesia/core/authorization";
import type {
  InstallationReport,
  InstallationReportReading,
  ReportedUpdate,
} from "@ekklesia/core/diagnostics";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import type { DiscoveredModule } from "@ekklesia/core/modules";
import {
  newPlatformUpdateRequestId,
  type OfferedAccess,
  type OfferedModule,
  type OfferedPlatformUpdate,
  PLATFORM_UPDATE_AHEAD_MS,
  type PlatformUpdate,
  type PlatformUpdateReason,
  type PlatformUpdateRequest,
  type PlatformUpdateRequestStatus,
  type PlatformUpdateRequests,
  type PlatformUpdateResults,
  type PlatformUpdateStateName,
  type RunningPlatformUpdate,
} from "@ekklesia/core/platform-update";
import { type Context, Hono } from "hono";
import { getAuthorizedPrincipal, requireTrustedOrigin } from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import { refuseCrossSite } from "./fetch-metadata.js";
import { type ModuleAccessView, newAccess } from "./module-installer-routes.js";
import { createTurns } from "./one-at-a-time.js";
import type { PeopleAtWork } from "./people-at-work.js";
import { requirePlatformOwner } from "./platform-owner-gate.js";
import { serviceAuditContext } from "./request-audit-context.js";

/**
 * Updating the platform itself (ADR 0152 §2): which newer version this server has found and prepared, and
 * asking it to look again, to update now or at a moment, or not to.
 *
 * The API does none of it, exactly as with modules (`./module-installer-routes.js`): it leaves the server one
 * fixed request (`PlatformUpdateRequests`) and reads what it tells. It can name only the offer that the server
 * made, never a version, a file or a command.
 *
 * - All of it is the platform owner's alone, reading included.
 * - A request is recorded in the security audit before it is made. One that can't be recorded isn't. How the
 *   update ended is recorded by `PlatformUpdateResults`, also that it was recorded and then never asked.
 * - What is checked here is checked again by the server, whose answer is the request's own status.
 *
 * Only fixed states, versions and moments leave here: no path, log or cause.
 */

export const PLATFORM_UPDATE_PATH = "/api/v1/platform-update";

interface OfferedView {
  readonly digest: string;
  readonly migrations: number;
  /** About how many seconds the Dashboard would be away. */
  readonly seconds: number;
}

/** What a module can do, as with modules (`ModuleAccessView`), or something this version has no words for. */
type OfferedAccessView = ModuleAccessView | Extract<OfferedAccess, { readonly kind: "other" }>;

export interface UpdatedAlongView
  extends Pick<OfferedModule, "icon" | "name" | "repository" | "sha256" | "version"> {
  readonly id: string;
  /** What it can do that it couldn't. */
  readonly newAccess: readonly OfferedAccessView[];
}

export interface LeftOutView {
  readonly id: string;
  readonly name: string;
  /** Whether it shows its own page on screens, which then don't have it. */
  readonly screens: boolean;
}

export interface PlatformUpdateResponse {
  /** Whether this server listens at all; if not, everything else is empty but `history`. */
  readonly available: boolean;
  readonly installed: string | null;
  /** The last look, and the last one that could ask for releases; `null` before the first. */
  readonly lookedAt: string | null;
  readonly completeAt: string | null;
  readonly state: PlatformUpdateStateName;
  /** The newer version it is about. */
  readonly version: string | null;
  readonly blockedBy: readonly {
    readonly reason: PlatformUpdateReason;
    /** The modules in the way, by name. */
    readonly modules: readonly { readonly id: string; readonly name: string }[];
  }[];
  /** What an owner approves: exactly this offer. */
  readonly offer:
    | (OfferedView & {
        /** Where its releases are, a web address. */
        readonly repository: string;
        /** The modules that are updated along with it. */
        readonly updates: readonly UpdatedAlongView[];
        /** Those that have no version for it, and are off until they have (ADR 0176). */
        readonly without: readonly LeftOutView[];
      })
    | null;
  /** The same version with every module as it is, where that can be chosen instead. */
  readonly only: OfferedView | null;
  readonly plan: { readonly id: string; readonly version: string; readonly at: string } | null;
  readonly running: RunningPlatformUpdate | null;
  /** How the last one ended, or that it didn't begin. */
  readonly last:
    | (Pick<ReportedUpdate, "at" | "reason" | "result"> & {
        readonly version: string;
        /** The modules that it was undone over, by name. */
        readonly modules: readonly { readonly id: string; readonly name: string }[];
      })
    | null;
  /** The last updates, the newest first, also those made at a terminal. */
  readonly history: readonly ReportedUpdate[];
  /** Whether the installation still has the proxy from before the last update, which the next one replaces. */
  readonly oldProxy: boolean;
  /** How many others have the Dashboard open: with any, "now" is in two minutes. */
  readonly others: number;
}

export interface PlatformUpdateRequestView extends Omit<PlatformUpdateRequestStatus, "format"> {
  readonly id: string;
}

export interface PlatformUpdateOptions {
  readonly requests: PlatformUpdateRequests;
  readonly results: Pick<PlatformUpdateResults, "asking" | "follow">;
  /** Appends to the security audit. */
  readonly record: (record: SecurityAuditRecordInput) => Promise<unknown>;
  /** Reads the installation report afresh. */
  readonly readInstallationReport: () => Promise<InstallationReportReading>;
}

export interface CreatePlatformUpdateRoutesOptions {
  readonly now?: () => Date;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  readonly platformUpdate: PlatformUpdateOptions;
  /** The installed modules, as this API runs with them. */
  readonly modules: readonly Pick<DiscoveredModule, "manifest">[];
  readonly people: PeopleAtWork;
  readonly runtime: EkklesiaIdentityRuntime;
  readonly trustedOrigins: ReadonlySet<string>;
}

/** Who asks: a platform owner, as `requirePlatformOwner` found. */
const viewer = (c: Context): EkklesiaUserId =>
  (getAuthorizedPrincipal(c) as { readonly userId: EkklesiaUserId }).userId;

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u;

/** The body, when it is an object with exactly these keys. */
async function readBody<K extends string>(
  c: Context,
  keys: readonly K[],
): Promise<Readonly<Record<K, unknown>> | undefined> {
  const body: unknown = await c.req.json().catch(() => undefined);
  return typeof body === "object" &&
    body !== null &&
    !Array.isArray(body) &&
    Object.keys(body).sort().join() === [...keys].sort().join()
    ? (body as Readonly<Record<K, unknown>>)
    : undefined;
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

type Plan =
  | { readonly digest: string; readonly at: Date }
  | { readonly digest: string; readonly at: null; readonly notice: boolean };

/** `{ digest, at, notice }`: at a moment, or now (`at` is `null`) with a notice to others or without. */
async function readPlan(c: Context): Promise<Plan | undefined> {
  const { at, digest, notice } = (await readBody(c, ["digest", "at", "notice"])) ?? {};
  if (!matches(digest, /^[0-9a-f]{64}$/u) || typeof notice !== "boolean") {
    return undefined;
  }
  if (at === null) {
    return { at, digest, notice };
  }
  if (!matches(at, INSTANT) || notice) {
    return undefined;
  }
  const moment = new Date(at);
  return Number.isNaN(moment.getTime()) ? undefined : { at: moment, digest };
}

export function createPlatformUpdateRoutes(options: CreatePlatformUpdateRoutesOptions): Hono {
  const routes = new Hono();
  const { readInstallationReport, record, requests, results } = options.platformUpdate;
  const now = options.now ?? (() => new Date());
  const requireOwner = requirePlatformOwner({
    platformOwners: options.platformOwners,
    runtime: options.runtime,
  });
  const asking = [
    refuseCrossSite,
    requireTrustedOrigin(options.trustedOrigins),
    platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES),
    requireOwner,
  ] as const;
  const inTurn = createTurns();

  routes.use(`${PLATFORM_UPDATE_PATH}/*`, async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
  });

  const manifests = new Map<string, DiscoveredModule["manifest"]>(
    options.modules.map(({ manifest }) => [manifest.id, manifest]),
  );
  const nameOf = (id: string) => manifests.get(id)?.name ?? id;
  const viewOfOffered = ({ digest, offer, seconds }: OfferedPlatformUpdate): OfferedView => ({
    digest,
    migrations: offer.migrations.length,
    seconds,
  });
  const viewOfUpdate = (id: string, to: OfferedModule): UpdatedAlongView => {
    const manifest = manifests.get(id);
    const isNew = manifest === undefined ? () => true : newAccess(manifest);
    return {
      ...(to.icon === undefined ? {} : { icon: to.icon }),
      newAccess: to.access
        .filter((access) => access.kind === "other" || isNew(access))
        .map((access) =>
          access.kind === "module" ? { ...access, name: nameOf(access.module) } : access,
        ),
      id,
      name: to.name,
      repository: to.repository,
      sha256: to.sha256,
      version: to.version,
    };
  };

  const viewOf = (
    state: PlatformUpdate | undefined,
    reported: InstallationReport["updates"],
    accountId: EkklesiaUserId,
  ): PlatformUpdateResponse => ({
    available: state !== undefined,
    blockedBy: (state?.blockedBy ?? []).map(({ modules, reason }) => ({
      modules: modules.map((id) => ({ id, name: nameOf(id) })),
      reason,
    })),
    completeAt: state?.completeAt ?? null,
    history: (reported?.history ?? []).toReversed(),
    installed: state?.installed ?? null,
    last:
      state === undefined || state.last === null
        ? null
        : {
            at: state.last.at,
            modules: state.last.modules.map((id) => ({ id, name: nameOf(id) })),
            reason: state.last.reason,
            result: state.last.result,
            version: state.last.version,
          },
    lookedAt: state?.lookedAt ?? null,
    offer:
      state === undefined || state.offer === null
        ? null
        : {
            ...viewOfOffered(state.offer),
            repository: state.offer.repository,
            updates: state.offer.offer.modules.flatMap(({ id, to }) =>
              to === null ? [] : viewOfUpdate(id, to),
            ),
            without: state.offer.offer.modules
              .filter(({ change }) => change === "without")
              .map(({ id }) => ({
                id,
                name: nameOf(id),
                screens: manifests.get(id)?.entrypoints.display !== undefined,
              })),
          },
    only: state === undefined || state.only === null ? null : viewOfOffered(state.only),
    oldProxy: reported?.oldProxy ?? false,
    others: options.people.others(accountId),
    plan:
      state === undefined || state.plan === null
        ? null
        : { at: state.plan.at, id: state.plan.id, version: state.plan.version },
    running: state?.running ?? null,
    state: state?.state ?? "current",
    version: state?.version ?? null,
  });

  routes.get(PLATFORM_UPDATE_PATH, refuseCrossSite, requireOwner, async (c) => {
    try {
      const [state, reading] = await Promise.all([
        requests.state(),
        // What can't be read has no history; Doctor and Settings → System say that it can't.
        readInstallationReport().catch(() => undefined),
      ]);
      const reported = reading?.kind === "read" ? reading.report.updates : undefined;
      return c.json(viewOf(state, reported, viewer(c)), 200);
    } catch {
      return c.json({ code: "PLATFORM_UPDATE_READ_FAILED" }, 503);
    }
  });

  routes.get(`${PLATFORM_UPDATE_PATH}/requests/:id`, refuseCrossSite, requireOwner, async (c) => {
    const id = c.req.param("id");
    try {
      const status = await requests.told(id);
      if (status === undefined) {
        return c.json({ code: "NOT_FOUND" }, 404);
      }
      const { at, reason, state, verb } = status;
      return c.json({ at, id, reason, state, verb } satisfies PlatformUpdateRequestView, 200);
    } catch {
      return c.json({ code: "PLATFORM_UPDATE_READ_FAILED" }, 503);
    }
  });

  /** Asks it, once `check` finds nothing against it in what this server tells now. `check` answers a refusal's
   * code, or what to ask and what to write down of it. */
  const ask = (
    c: Context,
    check: (
      state: PlatformUpdate,
      id: string,
    ) =>
      | string
      | {
          readonly request: PlatformUpdateRequest;
          readonly metadata?: Readonly<Record<string, number | string>>;
        },
  ): Promise<Response> =>
    inTurn(async () => {
      const state = await requests.state();
      if (state === undefined) {
        return c.json({ code: "PLATFORM_UPDATE_UNAVAILABLE" }, 409);
      }
      const id = newPlatformUpdateRequestId();
      const found = state.running === null ? check(state, id) : "UPDATE_RUNNING";
      if (typeof found === "string") {
        return c.json({ code: found }, 409);
      }
      const accountId = viewer(c);
      const who = {
        actor: { id: accountId, kind: "account" },
        ...securityAuditContextFields(await serviceAuditContext(c, options.runtime, accountId)),
      } as const;
      const make = async () => {
        await record(
          found.metadata === undefined
            ? { ...who, action: "platform.update.look" }
            : { ...who, action: "platform.update.request", metadata: found.metadata },
        );
        await requests.ask(id, found.request);
      };
      if (found.metadata?.planId === id) {
        await results.asking(id, make);
      } else {
        await make();
        results.follow();
      }
      return c.json({ id }, 202);
    }).catch(() => c.json({ code: "PLATFORM_UPDATE_REQUEST_FAILED" }, 503));

  routes.post(`${PLATFORM_UPDATE_PATH}/look`, ...asking, (c) =>
    ask(c, ({ plan }) =>
      plan === null ? { request: { verb: "platform-look" } } : "UPDATE_PLANNED",
    ),
  );

  routes.post(`${PLATFORM_UPDATE_PATH}/plan`, ...asking, async (c) => {
    const plan = await readPlan(c);
    if (plan === undefined) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    return ask(c, (state, id) => {
      if (state.plan !== null) {
        return "UPDATE_PLANNED";
      }
      const { digest } = plan;
      const chosen = [state.offer, state.only].find((offered) => offered?.digest === digest);
      if (chosen === undefined || chosen === null) {
        return "OFFER_CHANGED";
      }
      const ahead = plan.at === null ? 0 : plan.at.getTime() - now().getTime();
      if (ahead < 0 || ahead > PLATFORM_UPDATE_AHEAD_MS) {
        return "TIME";
      }
      const howMany = (change: "update" | "without") =>
        chosen.offer.modules.filter((module) => module.change === change).length;
      const [modulesUpdated, modulesLeftOut] = [howMany("update"), howMany("without")];
      const approved = {
        ...(modulesLeftOut === 0 ? {} : { modulesLeftOut }),
        ...(modulesUpdated === 0 ? {} : { modulesUpdated }),
        offerSha256: digest,
        planId: id,
        version: chosen.offer.to.version,
      };
      return plan.at === null
        ? {
            metadata: { ...approved, change: "now" },
            // Someone may have come since the owner was told that nobody else is there.
            request: {
              digest,
              notice: plan.notice || options.people.others(viewer(c)) > 0,
              verb: "platform-now",
            },
          }
        : {
            metadata: { ...approved, at: plan.at.toISOString(), change: "at" },
            request: { at: plan.at, digest, verb: "platform-at" },
          };
    });
  });

  routes.post(`${PLATFORM_UPDATE_PATH}/cancel`, ...asking, async (c) => {
    const { id: plan } = (await readBody(c, ["id"])) ?? {};
    if (!matches(plan, /^[0-9a-f]{32}$/u)) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    return ask(c, (state) =>
      state.plan?.id === plan
        ? {
            metadata: { change: "cancel", planId: plan, version: state.plan.version },
            request: { plan, verb: "platform-cancel" },
          }
        : "NOT_PLANNED",
    );
  });

  return routes;
}
