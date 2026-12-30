import { isEncryptionError } from "./errors.js";
import type { EncryptionService } from "./service.js";

/**
 * Finishes key destructions (ADR 0083 §1, step 2) that nobody else finished: the process that
 * committed the deletion stopped before it destroyed the keys, or a legal hold that kept them was
 * released. A deletion's own caller asks for the same pass right after it commits, so this one
 * usually finds nothing to do.
 */
export const KEY_DESTRUCTION_INTERVAL_MS = 60_000;

export interface KeyDestructionWorker {
  /** Waits for a pass that is running, and starts no other. */
  stop(): Promise<void>;
}

export function startKeyDestructionWorker(options: {
  readonly service: Pick<EncryptionService, "completeDestructions">;
  readonly intervalMs?: number;
  /** One fixed line when passes start to fail, and one when they work again. */
  readonly log?: (line: string) => void;
}): KeyDestructionWorker {
  const interval = options.intervalMs ?? KEY_DESTRUCTION_INTERVAL_MS;
  const log = options.log ?? ((line: string) => console.error(line));
  let stopped = false;
  let failing = false;
  let running: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const pass = async (): Promise<void> => {
    try {
      await options.service.completeDestructions();
      if (failing) log("Encryption keys of deleted data can be destroyed again.");
      failing = false;
    } catch (error) {
      if (!failing) {
        const reason = isEncryptionError(error) ? (error.reason ?? error.code) : "unknown";
        log(
          `[ENCRYPTION_DESTRUCTION_WAITING] Encryption keys of deleted data cannot be destroyed now (${reason}). It is tried again every minute. Run Doctor.`,
        );
      }
      failing = true;
    }
  };

  const schedule = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      running = pass().finally(schedule);
    }, interval);
    timer.unref();
  };
  schedule();

  return Object.freeze({
    async stop(): Promise<void> {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  });
}
