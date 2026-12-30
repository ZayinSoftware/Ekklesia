import { randomBytes } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/** The variable that names the directory of these requests inside the container (ADR 0167 §13). */
export const BACKUP_REQUESTS_DIRECTORY_ENV = "EKKLESIA_BACKUP_REQUESTS_DIR";

const REFUSALS = ["elsewhere", "unfinished", "no-kit"] as const;

/**
 * Why this server makes no backup now: another server is in charge of the installation, something on this
 * one has to be finished first, such as an update, or there is no recovery kit yet that could open it.
 */
export type BackupRefusal = (typeof REFUSALS)[number];

/** Where a backup that was asked for stands, until one begins. From then on the report says it. */
export type BackupRequestState =
  | { readonly state: "none" }
  | { readonly state: "waiting"; readonly since: string }
  | { readonly state: "refused"; readonly reason: BackupRefusal };

/**
 * Asks this server for a backup now (ADR 0167 §13), which is all the API can ask of it, and reads what
 * became of that. `deploy/ekklesia-install`, "Back up now", is the other side.
 */
export interface BackupRequests {
  /** Whether this server listens. One without the installer, or without a place for backups, never does. */
  listens(): Promise<boolean>;
  ask(): Promise<void>;
  state(): Promise<BackupRequestState>;
}

const NONE: BackupRequestState = Object.freeze({ state: "none" });
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;

function readRequest(told: string): BackupRequestState {
  let given: unknown;
  try {
    given = JSON.parse(told);
  } catch {
    return NONE;
  }
  const { at, format, reason, state } = (given ?? {}) as Readonly<Record<string, unknown>>;
  if (format !== 1) {
    return NONE;
  }
  if (state === "waiting" && typeof at === "string" && MOMENT.test(at)) {
    return Object.freeze({ since: at, state });
  }
  const refusal = REFUSALS.find((known) => known === reason);
  return state === "refused" && refusal !== undefined
    ? Object.freeze({ reason: refusal, state })
    : NONE;
}

/**
 * `directory` holds two: `asked`, the only one of these that the API can write in, where any file is a
 * request, and `told`, which is root's and which the API reads.
 */
export function createBackupRequests(directory: string | undefined): BackupRequests {
  const root = directory !== undefined && path.isAbsolute(directory) ? directory : undefined;
  const told = async (name: string): Promise<string | undefined> =>
    root === undefined
      ? undefined
      : readFile(path.join(root, "told", name), "utf8").catch(() => undefined);

  /** When the oldest request was made that this server has not taken yet. */
  const askedAt = async (): Promise<string | undefined> => {
    const asked = path.join(root ?? "", "asked");
    const names = root === undefined ? [] : await readdir(asked).catch((): string[] => []);
    const times = await Promise.all(
      names.map((name) =>
        stat(path.join(asked, name)).then(
          ({ mtimeMs }) => mtimeMs,
          () => undefined,
        ),
      ),
    );
    const known = times.filter((time) => time !== undefined);
    return known.length === 0
      ? undefined
      : new Date(Math.min(...known)).toISOString().replace(/\.\d{3}Z$/u, "Z");
  };

  return Object.freeze({
    async ask() {
      const id = randomBytes(16).toString("hex");
      await writeFile(path.join(root ?? "", "asked", id), "", { flag: "wx", mode: 0o600 });
    },
    listens: async () => (await told("ready")) !== undefined,
    async state(): Promise<BackupRequestState> {
      // In this order: the server says that a request waits before it takes it away.
      const since = await askedAt();
      if (since !== undefined) {
        return Object.freeze({ since, state: "waiting" });
      }
      const request = await told("request");
      return request === undefined ? NONE : readRequest(request);
    },
  });
}
