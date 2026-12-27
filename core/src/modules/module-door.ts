import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** Where the installer closes the door, which the API can only read, and where the API answers it. */
const CLOSED = path.join("told", "closed");
const STARTED = path.join("asked", "started");
const AGAIN_MS = 100;

/**
 * How the API waits for the installer while it changes a module (ADR 0143 §5).
 *
 * `deploy/ekklesia-install` closes the door before it starts the API with the change. The API starts
 * every module behind it, says so, and answers nobody. The installer then decides, on its disk, that the
 * change stays, and opens the door; or it undoes the change. Whatever somebody entered in between could
 * be undone with it, so there must be no in between.
 *
 * The door is a file on the server, not something the API is told once: an API that starts again by
 * itself, as after a power cut, finds it closed too.
 */
export interface ModuleDoor {
  /** Whether it is closed now. Asked before the first module starts: what they do is held then. */
  isClosed(): Promise<boolean>;
  /** Resolves once the door is open. `waiting` is called, once, only if it was closed. */
  untilOpen(waiting: () => void): Promise<void>;
}

export interface ModuleDoorOptions {
  /** Tests only: how long until it looks again. */
  readonly againMs?: number;
}

/**
 * `directory` is the installer's directory of module requests. Without one, or with a relative path,
 * nothing on this server changes modules, and there is no door.
 */
export function createModuleDoor(
  directory: string | undefined,
  options: ModuleDoorOptions = {},
): ModuleDoor {
  const root = directory !== undefined && path.isAbsolute(directory) ? directory : undefined;
  // Anything but its absence counts as closed: a wrong guess the other way could lose work.
  const isClosed = async () =>
    root !== undefined &&
    (await stat(path.join(root, CLOSED)).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== "ENOENT" && error.code !== "ENOTDIR",
    ));
  return Object.freeze({
    isClosed,
    async untilOpen(waiting: () => void) {
      if (root === undefined) {
        return;
      }
      for (let first = true; await isClosed(); first = false) {
        if (first) {
          waiting();
        }
        // Each time: the installer takes it away when it begins to wait for it.
        await writeFile(path.join(root, STARTED), "", { mode: 0o600 }).catch(() => undefined);
        await delay(options.againMs ?? AGAIN_MS);
      }
    },
  });
}
