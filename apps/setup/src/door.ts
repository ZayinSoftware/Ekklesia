import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import path from "node:path";
import {
  type PairedRequest,
  readSetupAnswer,
  readSetupState,
  type SetupAnswer,
  type SetupRequest,
  type SetupState,
} from "@ekklesia/setup-link";

/** Longer than the installer's side takes for anything it answers at once. */
const ANSWER_MS = 300_000;
const MAX_ANSWER = 262_144;
const LOOK_MS = 500;

/**
 * The connector's one way to the installer (ADR 0135 §3): a directory it can only read, with the socket
 * it asks on and the file that says how far setup is. What the installer does with a request is the
 * installer's business.
 */
export interface SetupDoor {
  ask(request: PairedRequest | SetupRequest): Promise<SetupAnswer>;
  /** Calls the listener with how far setup is, now and each time it changes, until the result is called. */
  watch(listener: (state: SetupState) => void): () => void;
  close(): void;
}

const REFUSED: SetupAnswer = { ok: false, problem: "server" };

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** One request on a connection of its own, answered with one line. */
function askInstaller(
  socketPath: string,
  request: PairedRequest | SetupRequest,
): Promise<SetupAnswer> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    let said = "";
    const late = setTimeout(() => socket.destroy(), ANSWER_MS);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: string) => {
      said += chunk;
      if (said.length > MAX_ANSWER) {
        said = "";
        socket.destroy();
      }
    });
    // Always followed by `close`.
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(late);
      resolve(readSetupAnswer(parse(said)) ?? REFUSED);
    });
  });
}

export async function openDoor(directory: string, lookMs = LOOK_MS): Promise<SetupDoor> {
  const listeners = new Set<(state: SetupState) => void>();
  const stateFile = path.join(directory, "state.json");
  let text = "";
  let state: SetupState | undefined;

  async function look(): Promise<void> {
    // Written whole under another name and renamed, so it is never read half written.
    const now = await readFile(stateFile, "utf8").catch(() => text);
    const changed = now === text ? undefined : readSetupState(parse(now));
    text = now;
    if (changed) {
      state = changed;
      for (const listener of [...listeners]) {
        listener(changed);
      }
    }
  }
  await look();
  if (!state) {
    throw new Error("The installer has not said how far setup is.");
  }
  const looking = setInterval(() => void look(), lookMs);
  return {
    ask: (request) => askInstaller(path.join(directory, "requests.sock"), request),
    close: () => clearInterval(looking),
    watch: (listener) => {
      listeners.add(listener);
      if (state) {
        listener(state);
      }
      return () => listeners.delete(listener);
    },
  };
}
