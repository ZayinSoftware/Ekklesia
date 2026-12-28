import type { SecurityAuditRecordInput } from "../audit/index.js";
import {
  isOpenModuleRequest,
  type ModuleRequests,
  type ToldModuleRequest,
} from "./module-requests.js";

/** The action that records what became of a change of an installed module (ADR 0143 §3). */
const RESULT = "module.change.result";
/** How long until a change that is under way is looked at again, and until a record is tried again. */
const AGAIN_MS = 3000;
const RETRY_MS = 60_000;

export interface ModuleRequestResultsOptions {
  readonly requests: Pick<ModuleRequests, "all">;
  /** Appends to the security audit. */
  readonly record: (record: SecurityAuditRecordInput) => Promise<unknown>;
  /** Tests only: how long until it looks, or tries, again. */
  readonly again?: number;
}

export interface ModuleRequestResults {
  /** Looks now, and again until nothing that was asked is open. */
  follow(): void;
  /** Resolves once nothing more is recorded. */
  stop(): Promise<void>;
}

function resultRecord({ id, status }: ToldModuleRequest): SecurityAuditRecordInput | undefined {
  return status.verb === "look" || isOpenModuleRequest(status)
    ? undefined
    : {
        action: RESULT,
        actor: { kind: "system" },
        idempotencyKey: `${RESULT}:${id}`,
        metadata: { change: status.verb, requestId: id },
        targetId: status.module ?? undefined,
        ...(status.state === "done"
          ? {}
          : {
              outcome: "failed",
              reasonCode: (status.reason ?? "FAILED").toLowerCase().replaceAll("_", "-"),
            }),
      };
}

/**
 * Records what became of each change that was asked for. The server makes the change with the API
 * stopped, so the API that asked is never the one that sees the end: whichever runs next records what
 * it is told. Each record's key is its request's id, so one that is there already is never written
 * twice, whatever restarts in between.
 */
export function createModuleRequestResults(
  options: ModuleRequestResultsOptions,
): ModuleRequestResults {
  const recorded = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let following: Promise<void> | undefined;
  let wanted = false;
  let stopped = false;

  /** Records every result there is, and says when to look again, if at all. */
  const look = async (): Promise<number | undefined> => {
    try {
      const known = await options.requests.all();
      for (const request of known) {
        const record = recorded.has(request.id) ? undefined : resultRecord(request);
        if (record !== undefined) {
          await options.record(record);
          recorded.add(request.id);
        }
      }
      return known.some(({ status }) => status.verb !== "look" && isOpenModuleRequest(status))
        ? AGAIN_MS
        : undefined;
    } catch {
      // Nothing is lost: what the server told stays for a week.
      return RETRY_MS;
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
