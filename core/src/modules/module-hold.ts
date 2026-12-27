import type { Awaitable } from "@ekklesia/contracts";

/** How long a module's `start()` may go on once something it did is held, before it is given up. */
export const MODULE_HELD_START_TIMEOUT_MS = 10_000;

/**
 * What modules do beyond their own tables, held while the change they start with is not decided
 * (ADR 0143 §6).
 *
 * `deploy/ekklesia-install` can undo a change until it is decided: it puts back the package and every
 * module's tables. A stored file that was replaced, and access that was taken away, it can't. So Core's
 * services for modules call `untilOpen` before each of those. Then either the change is decided and the
 * call goes on, or it is undone and this process ends with the call still waiting.
 */
export interface ModuleHold {
  /** Resolves when this module may do something that undoing the change would not take back. */
  untilOpen(moduleId: string): Promise<void>;
  /** Runs the work once every module has started and nothing is held, or now if that has been. Work
   * that fails is logged, without its error, and harms nothing else. */
  whenOpen(moduleId: string, work: () => Awaitable<void>): void;
  /**
   * Runs one module's `start()`. A hook that waits for something held would wait for ever, because the
   * change is decided only once every module has started: it is given up with a `ModuleHeldStartError`.
   */
  start(moduleId: string, hook: () => unknown): Promise<void>;
  /** Every module has started, and the change, if there was one, is decided. */
  open(): void;
}

/** A module's `start()` waited for something that is held until every module has started. */
export class ModuleHeldStartError extends Error {
  constructor() {
    super("The module's start() waited for something held until the change of modules is decided.");
    this.name = "ModuleHeldStartError";
  }
}

export interface ModuleHoldOptions {
  /** Whether this start is part of a change that is not decided: the door is closed. */
  readonly held: boolean;
  /** Where one fixed line goes when a module's work failed. */
  readonly log: (line: string) => void;
  /** Tests only: instead of `MODULE_HELD_START_TIMEOUT_MS`. */
  readonly startTimeoutMs?: number;
}

export function createModuleHold(options: ModuleHoldOptions): ModuleHold {
  const startTimeoutMs = options.startTimeoutMs ?? MODULE_HELD_START_TIMEOUT_MS;
  let { held } = options;
  let isOpen = false;
  const waiting: (() => void)[] = [];
  /** The module that is starting, and what to do when a call of its own is held. */
  let starting: { readonly moduleId: string; readonly onHeld: () => void } | undefined;

  return Object.freeze({
    async untilOpen(moduleId: string) {
      if (!held) {
        return;
      }
      if (starting?.moduleId === moduleId) {
        starting.onHeld();
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    },
    whenOpen(moduleId: string, work: () => Awaitable<void>) {
      const run = () => {
        // Never at once: a module that is still starting goes on with its own line first.
        Promise.resolve()
          .then(work)
          .catch(() =>
            options.log(`[modules] Work that module ${moduleId} began by itself failed.`),
          );
      };
      if (isOpen) {
        run();
      } else {
        waiting.push(run);
      }
    },
    async start(moduleId: string, hook: () => unknown) {
      let timer: NodeJS.Timeout | undefined;
      const waitsForEver = new Promise<never>((_resolve, reject) => {
        starting = {
          moduleId,
          onHeld: () => {
            timer ??= setTimeout(() => reject(new ModuleHeldStartError()), startTimeoutMs);
          },
        };
      });
      try {
        await Promise.race([hook(), waitsForEver]);
      } finally {
        starting = undefined;
        clearTimeout(timer);
      }
    },
    open() {
      held = false;
      isOpen = true;
      // In the order they came.
      for (const go of waiting.splice(0)) {
        go();
      }
    },
  });
}
