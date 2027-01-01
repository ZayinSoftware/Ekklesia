import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { waitingPageAssetUrls } from "@ekklesia/shell/waiting-page";
import {
  NO_LOOK,
  parseWaitingLook,
  WAITING_LOOK_MAX_BYTES,
  type WaitingLookFile,
} from "./waiting-look.js";
import { createWaitingServer, readBounded, watchWaitingState } from "./waiting-server.js";

/**
 * The waiting page's process (ADR 0152 §9): `node apps/api/dist/waiting-page.js`, in a container of its own
 * from the installed release's image. The installer mounts one directory with two files, read-only:
 *
 *   state.json   what is done to this server now (`@ekklesia/shell/waiting-page`)
 *   look.json    the church's name and logo (`waiting-look.ts`), when they could be copied
 *
 * It takes nothing else: no database, no secret, no configuration of the API's. It loads little of the
 * platform's code, because between the API and this page nobody is answered.
 */
const DIRECTORY = process.env.EKKLESIA_WAITING_DIR || "/run/ekklesia/waiting";

async function readLook(): Promise<WaitingLookFile> {
  const text = await readBounded(path.join(DIRECTORY, "look.json"), WAITING_LOOK_MAX_BYTES);
  return text === undefined ? NO_LOOK : parseWaitingLook(text);
}

export async function main(): Promise<void> {
  const [script, robotoLatin, robotoLatinExt] = await Promise.all([
    readFile(new URL(waitingPageAssetUrls.script), "utf8"),
    readFile(new URL(waitingPageAssetUrls.robotoLatin)),
    readFile(new URL(waitingPageAssetUrls.robotoLatinExt)),
  ]);
  const server = createWaitingServer({
    fonts: { robotoLatin, robotoLatinExt },
    look: readLook().catch(() => NO_LOOK),
    script,
    state: watchWaitingState(path.join(DIRECTORY, "state.json")),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(
      Number(process.env.EKKLESIA_API_PORT || "3000"),
      process.env.EKKLESIA_API_HOST || "127.0.0.1",
      resolve,
    );
  });
  console.error("The waiting page answers for the API.");
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  main().catch(() => {
    // Never the caught value: it may name a path of this server.
    console.error("The waiting page could not start.");
    process.exitCode = 1;
  });
}
