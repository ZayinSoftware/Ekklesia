import type { SecurityAuditRecordInput } from "../audit/index.js";
import type { PlatformUpdateEnd } from "./platform-update.js";
import { PLATFORM_UPDATE_RESULT_ACTION, platformUpdateResultKey } from "./platform-update-audit.js";
import type { PlatformUpdateRequests } from "./platform-update-requests.js";

const HOUR_MS = 60 * 60 * 1000;
/** How often a plan is looked at from an hour before its time on, and what isn't settled yet is looked at again. */
const AGAIN_MS = 60_000;

export interface PlatformUpdateResultsOptions {
  readonly requests: Pick<PlatformUpdateRequests, "knows" | "recorded" | "state" | "waiting">;
  /** Appends to the security audit. */
  readonly record: (record: SecurityAuditRecordInput) => Promise<unknown>;
  /** What the security audit has as asked for, and no end of (`readOpenPlatformUpdates`). */
  readonly open: () => Promise<readonly string[]>;
  readonly now?: () => Date;
  /** Tests only: how long until it looks, or tries, again. */
  readonly again?: number;
}

export interface PlatformUpdateResults {
  /** Looks now, and again for as long as something that was asked hasn't ended, or isn't recorded. */
  follow(): void;
  /** Has `ask` record the request for one update and make it, and follows that. Each is made through this: what the
   * audit has and the server hasn't is given up as never asked, but not while it is being asked. */
  asking(plan: string, ask: () => Promise<void>): Promise<void>;
  /** Resolves once nothing more is recorded. */
  stop(): Promise<void>;
}

const recordOf = (id: string) =>
  ({
    action: PLATFORM_UPDATE_RESULT_ACTION,
    actor: { kind: "system" },
    idempotencyKey: platformUpdateResultKey(id),
    metadata: { planId: id },
  }) as const;

/**
 * The end of one that the audit has, and of which the server has nothing: neither the request, nor a plan, nor an end.
 *
 * - Never asked: the API ended between the two, or could not ask. Nobody was told that it was asked, so it isn't asked
 *   again: an update that begins long after the owner saw an error is none that they approved.
 * - Asked, and its end was answered as recorded: then the audit is an earlier one, which a restore brought back. The
 *   update isn't under way or planned; how it ended isn't known here any more.
 */
const lostRecord = (id: string, known: boolean): SecurityAuditRecordInput => ({
  ...recordOf(id),
  ...(known
    ? { outcome: "failed", reasonCode: "unknown" }
    : { outcome: "refused", reasonCode: "not-asked" }),
});

function resultRecord({
  id,
  reason,
  result,
  version,
}: PlatformUpdateEnd): SecurityAuditRecordInput {
  const why = (reason ?? "").toLowerCase().replaceAll("_", "-");
  return {
    ...recordOf(id),
    metadata: { planId: id, ...(version === null ? {} : { version }) },
    ...(result === "installed"
      ? {}
      : result === "refused"
        ? { outcome: "refused", reasonCode: why }
        : { outcome: "failed", reasonCode: why === "" ? result : `${result}-${why}` }),
  };
}

/**
 * Records what became of each update that was asked for: under its plan's id, so once, whichever API is the
 * one to see it. An update is made with the API stopped, so that is never the one that asked; one that didn't
 * begin leaves the same one running, which is why it goes on looking.
 *
 * **None is lost.** What was asked stays with the server until it takes it, which may be long after. How it ended
 * stays there too, beside any others, until this answers that the audit has it. And a request that is in the audit but
 * never reached the server, since the API ended in between, is found in the audit itself when the next API starts. So
 * nothing is remembered here that another API couldn't find out again.
 */
export function createPlatformUpdateResults(
  options: PlatformUpdateResultsOptions,
): PlatformUpdateResults {
  const { record, requests } = options;
  const now = options.now ?? (() => new Date());
  /** Only so that nothing is written again while the server has yet to read the answer. */
  const written = new Set<string>();
  /** What the audit has, and no end of. Read from it at first and whenever a request failed: then only it says
   * whether that is in it. */
  const open = new Set<string>();
  let openIsRead = false;
  const beingAsked = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let following: Promise<void> | undefined;
  let wanted = false;
  let stopped = false;

  const settle = async (end: PlatformUpdateEnd): Promise<void> => {
    if (!written.has(end.id)) {
      await record(resultRecord(end));
      written.add(end.id);
    }
    open.delete(end.id);
    await requests.recorded(end.id);
  };
  /** Gives up what the audit has and the server hasn't. Says whether something else of it is still to end. */
  const reconcile = async (): Promise<boolean> => {
    if (!openIsRead) {
      openIsRead = true;
      try {
        for (const id of await options.open()) {
          open.add(id);
        }
      } catch (error) {
        openIsRead = false;
        throw error;
      }
    }
    // One that is being made now is looked at once it was.
    const looked = [...open].filter((id) => !beingAsked.has(id));
    if (looked.length === 0) {
      return open.size > 0;
    }
    const known = new Map<string, boolean>();
    for (const id of looked) {
      known.set(id, await requests.knows(id));
    }
    // After that: the server tells of a plan and of an end before it takes the request that is over with them. While it
    // tells nothing, or of an update under way or an end that isn't recorded yet, there may be more to hear.
    const waiting = await requests.waiting();
    const state = await requests.state();
    if (waiting || state === undefined || state.running !== null || state.ended.length > 0) {
      return true;
    }
    for (const id of looked) {
      if (id !== state.plan?.id && !stopped) {
        await record(lostRecord(id, known.get(id) === true));
        open.delete(id);
      }
    }
    return [...open].some((id) => id !== state.plan?.id);
  };
  /** Records every end that is told, and says when to look again, if at all. */
  const look = async (): Promise<number | undefined> => {
    try {
      // In this order: the server tells of what it was asked before it takes it.
      const waiting = await requests.waiting();
      const state = await requests.state();
      for (const end of state?.ended ?? []) {
        // One that can't be written down doesn't keep the others from it. It is told until it is.
        if (!stopped) {
          await settle(end).catch(() => undefined);
        }
      }
      const more = await reconcile();
      if (
        more ||
        waiting ||
        (state !== undefined && (state.running !== null || state.ended.length > 0))
      ) {
        return AGAIN_MS;
      }
      if (state === undefined || state.plan === null) {
        return undefined;
      }
      const until = Date.parse(state.plan.at) - now().getTime();
      return until > HOUR_MS ? until - HOUR_MS : AGAIN_MS;
    } catch {
      return AGAIN_MS;
    }
  };
  const followNow = async (): Promise<void> => {
    let after: number | undefined;
    while (wanted && !stopped) {
      wanted = false;
      after = await look();
    }
    following = undefined;
    if (after !== undefined && !stopped) {
      timer = setTimeout(follow, options.again ?? after);
      timer.unref();
    }
  };
  function follow(): void {
    clearTimeout(timer);
    wanted = true;
    following ??= followNow();
  }

  return Object.freeze({
    follow,
    async asking(plan: string, ask: () => Promise<void>) {
      beingAsked.add(plan);
      try {
        await ask();
        open.add(plan);
      } catch (error) {
        openIsRead = false;
        throw error;
      } finally {
        beingAsked.delete(plan);
        follow();
      }
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await following;
    },
  });
}
