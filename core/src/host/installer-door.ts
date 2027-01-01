import { stat } from "node:fs/promises";
import path from "node:path";

const CLOSED = path.join("told", "closed");

/**
 * Whether this server's installer has closed the door (ADR 0143 §5, ADR 0152 §6): it is trying a change
 * that it can still undo, so nothing may be done yet that undoing it would lose, or could not take back.
 *
 * `directory` is where the installer is asked and answers (`EKKLESIA_MODULE_REQUESTS_DIR`). Without one,
 * or with a relative path, nothing on this server makes such a change, and there is no door.
 *
 * It is a file on the server's disk, not something a service is told once: one that Docker started again
 * by itself, as after a power cut, finds it closed too.
 */
export async function installerDoorIsClosed(directory: string | undefined): Promise<boolean> {
  if (directory === undefined || !path.isAbsolute(directory)) {
    return false;
  }
  // Anything but its absence counts as closed: a wrong guess the other way could lose work.
  return stat(path.join(directory, CLOSED)).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== "ENOENT" && error.code !== "ENOTDIR",
  );
}
