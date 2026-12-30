import type { SecurityAuditRecordInput } from "../audit/index.js";
import type { PlatformUpdateEnd } from "./platform-update.js";
import type { PlatformUpdateRequests } from "./platform-update-requests.js";

/** The action that records what became of an update that an owner asked for (ADR 0152 §2). */
const RESULT = "platform.update.result";
const HOUR_MS = 60 * 60 * 1000;
/** How often a plan is looked at from an hour before its time on, and what isn't settled yet is looked at again. */
const AGAIN_MS = 60_000;

export interface PlatformUpdateResultsOptions {
  readonly requests: Pick<PlatformUpdateRequests, "recorded" | "state" | "waiting">;
  /** Appends to the security audit. */
  readonly record: (record: SecurityAuditRecordInput) => Promise<unknown>;
  readonly now?: () => Date;
  /** Tests only: how long until it looks, or tries, again. */
  readonly again?: number;
}

export interface PlatformUpdateResults {
  /** Looks now, and again for as long as something that was asked hasn't ended, or isn't recorded. */
  follow(): void;
  /** Resolves once nothing more is recorded. */
  stop(): Promise<void>;
}

function resultRecord({
  id,
  reason,
  result,
  version,
}: PlatformUpdateEnd): SecurityAuditRecordInput {
  const why = (reason ?? "").toLowerCase().replaceAll("_", "-");
  return {
    action: RESULT,
    actor: { kind: "system" },
    idempotencyKey: `${RESULT}:${id}`,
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
 * stays there too, beside any others, until this answers that the audit has it. So nothing is remembered here that
 * another API couldn't find out again.
 */
export function createPlatformUpdateResults(
  options: PlatformUpdateResultsOptions,
): PlatformUpdateResults {
  const { record, requests } = options;
  const now = options.now ?? (() => new Date());
  /** Only so that nothing is written again while the server has yet to read the answer. */
  const written = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let following: Promise<void> | undefined;
  let wanted = false;
  let stopped = false;

  const settle = async (end: PlatformUpdateEnd): Promise<void> => {
    if (!written.has(end.id)) {
      await record(resultRecord(end));
      written.add(end.id);
    }
    await requests.recorded(end.id);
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
      if (waiting || (state !== undefined && (state.running !== null || state.ended.length > 0))) {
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
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await following;
    },
  });
}
