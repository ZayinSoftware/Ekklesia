import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/** The variable that names the setup's directory inside the container (ADR 0135 §8). */
export const SETUP_DIRECTORY_ENV = "EKKLESIA_SETUP_DIR";

/** How to reach a setup that this server opened: its page, for this server, and the pairing code. */
export interface OpenedSetup {
  readonly address: string;
  readonly code: string;
}

export type SetupRequestState =
  | { readonly state: "waiting" }
  | { readonly state: "failed" }
  | { readonly state: "opened"; readonly setup: OpenedSetup };

/**
 * Asks this server to open the guided setup (ADR 0135 §8), which is all the API can ask of it, and
 * reads what it was told. `deploy/ekklesia-setup` is the other side.
 */
export interface SetupOpener {
  /** Whether this server listens. A deployment without the installer never does. */
  listens(): Promise<boolean>;
  /** The request's id. */
  ask(): Promise<string>;
  told(id: string): Promise<SetupRequestState>;
}

const ADDRESS = /^https:\/\/[a-z0-9.-]{1,253}(?:\/[A-Za-z0-9._-]{1,100}){0,4}\/#[0-9.:]{7,45}$/;
const CODE = /^[A-Z2-7]{8}$/;

function readTold(told: string): SetupRequestState {
  let given: unknown;
  try {
    given = JSON.parse(told);
  } catch {
    return { state: "failed" };
  }
  const { address, code } = (given ?? {}) as Readonly<Record<string, unknown>>;
  return typeof address === "string" &&
    typeof code === "string" &&
    ADDRESS.test(address) &&
    CODE.test(code)
    ? { setup: { address, code }, state: "opened" }
    : { state: "failed" };
}

/**
 * `directory` holds two: `asked`, the only one of the installer's that the API can write in, where a
 * request is an empty file with its id for a name, and `told`, which is root's and which the API reads.
 */
export function createSetupOpener(directory: string | undefined): SetupOpener {
  const read = async (name: string): Promise<string | undefined> => {
    if (directory === undefined || !path.isAbsolute(directory)) {
      return undefined;
    }
    return readFile(path.join(directory, "told", name), "utf8").catch(() => undefined);
  };
  return Object.freeze({
    async ask() {
      const id = randomBytes(16).toString("hex");
      await writeFile(path.join(directory ?? "", "asked", id), "", { flag: "wx", mode: 0o600 });
      return id;
    },
    listens: async () => (await read("ready")) !== undefined,
    async told(id: string): Promise<SetupRequestState> {
      const told = /^[0-9a-f]{32}$/.test(id) ? await read(id) : undefined;
      return told === undefined ? { state: "waiting" } : readTold(told);
    },
  });
}
