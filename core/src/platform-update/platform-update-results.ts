import type { SecurityAuditRecordInput } from "../audit/index.js";
import type { PlatformUpdateRequests } from "./platform-update-requests.js";

/** The action that records what became of an update that an owner asked for (ADR 0152 §2). */
const RESULT = "platform.update.result";
const HOUR_MS = 60 * 60 * 1000;
/** How often a plan is looked at from an hour before its time on, and until a record is tried again. */
const AGAIN_MS = 60_000;

export interface PlatformUpdateResultsOptions {
  readonly requests: Pick<PlatformUpdateRequests, "state">;
  /** Appends to the security audit. */
  readonly record: (record: SecurityAuditRecordInput) => Promise<unknown>;
  readonly now?: () => Date;
  /** Tests only: how long until it looks, or tries, again. */
  readonly again?: number;
}

export interface PlatformUpdateResults {
  /** Looks now, and again for as long as an update is planned or under way. */
  follow(): void;
  /** Resolves once nothing more is recorded. */
  stop(): Promise<void>;
}

/**
 * Records what became of each update that was asked for: under its plan's id, so once, whichever API is the
 * one to see it. An update is made with the API stopped, so that is never the one that asked; one that didn't
 * begin leaves the same one running, which is why it goes on looking.
 */
export function createPlatformUpdateResults(
  options: PlatformUpdateResultsOptions,
): PlatformUpdateResults {
  const now = options.now ?? (() => new Date());
  let recorded: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let following: Promise<void> | undefined;
  let wanted = false;
  let stopped = false;

  /** Records the last result if it isn't yet, and says when to look again, if at all. */
  const look = async (): Promise<number | undefined> => {
    try {
      const state = await options.requests.state();
      const last = state?.last ?? null;
      if (last !== null && last.id !== null && last.id !== recorded) {
        await options.record({
          action: RESULT,
          actor: { kind: "system" },
          idempotencyKey: `${RESULT}:${last.id}`,
          metadata: { planId: last.id, version: last.version },
          ...(last.result === "installed"
            ? {}
            : {
                outcome: "failed",
                reasonCode: `${last.result}-${(last.reason ?? "FAILED").toLowerCase().replaceAll("_", "-")}`,
              }),
        });
        recorded = last.id;
      }
      if (state === undefined || (state.plan === null && state.running === null)) {
        return undefined;
      }
      const until = state.plan === null ? 0 : Date.parse(state.plan.at) - now().getTime();
      return until > HOUR_MS ? until - HOUR_MS : AGAIN_MS;
    } catch {
      // Nothing is lost: the server tells of the last one until the next one ends.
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
