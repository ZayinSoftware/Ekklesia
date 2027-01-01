import { randomBytes } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type ModuleFindings,
  type ModuleRequestStatus,
  type ModuleRequestVerb,
  parseModuleFindings,
  parseModuleRequestStatus,
} from "./module-offer.js";

/** Everything the API can ask of the server about modules. */
export type ModuleRequest =
  | { readonly verb: "look" }
  | {
      readonly verb: "install" | "update" | "back";
      readonly module: string;
      readonly digest: string;
    }
  | { readonly verb: "remove" | "restart"; readonly module: string };

export interface ToldModuleRequest {
  readonly id: string;
  readonly status: ModuleRequestStatus;
}

/**
 * How the API has this server look for, install, update, take back and remove modules, and what it is told
 * (ADR 0143 §3). `deploy/ekklesia-install maintenance modules` is the other side.
 *
 * What isn't there is answered as that. What can't be read is an error, which may name a path: "nothing
 * is open" is never said of requests that couldn't be looked at.
 */
export interface ModuleRequests {
  /** Whether this server listens. A deployment without the installer, or without systemd, never does. */
  listens(): Promise<boolean>;
  /** What the last look found; `undefined` before the first one. */
  findings(): Promise<ModuleFindings | undefined>;
  /** Asks, under an id of {@link newModuleRequestId}'s. */
  ask(id: string, request: ModuleRequest): Promise<void>;
  /** Where one request stands; `undefined` for one this server doesn't know. */
  told(id: string): Promise<ModuleRequestStatus | undefined>;
  /** Every request this server knows, those it has not taken up yet included, the oldest first. */
  all(): Promise<readonly ToldModuleRequest[]>;
}

const REQUEST_ID = /^[0-9a-f]{32}$/u;
const ASKED = /^([0-9a-f]{32})\.(look|install|update|back|remove|restart)(?:\.([a-z][a-z0-9-]*))?/u;

export function newModuleRequestId(): string {
  return randomBytes(16).toString("hex");
}

function requestName(id: string, request: ModuleRequest): string {
  switch (request.verb) {
    case "look":
      return `${id}.look`;
    case "install":
    case "update":
    case "back":
      return `${id}.${request.verb}.${request.module}.${request.digest}`;
    case "remove":
    case "restart":
      return `${id}.${request.verb}.${request.module}`;
  }
}

async function ifThere<T>(reading: Promise<T>): Promise<T | undefined> {
  try {
    return await reading;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

/**
 * `directory` holds two: `asked`, the only one of the installer's that the API can write in, where a
 * request is an empty file whose name is all of it, and `told`, which is root's and which the API reads.
 * The installer makes both, so one that is configured and isn't there can't be read either.
 */
export function createModuleRequests(directory: string | undefined): ModuleRequests {
  const root = directory !== undefined && path.isAbsolute(directory) ? directory : undefined;
  const names = async (part: "asked" | "told"): Promise<readonly string[]> =>
    root === undefined ? [] : readdir(path.join(root, part));
  /** What the server tells under `name`. Looked for in the list first: to a read alone, a directory that
   * is gone for a moment is the same as a file that isn't in it. */
  const read = async (name: string): Promise<string | undefined> =>
    (await names("told")).includes(name)
      ? readFile(path.join(root ?? "", "told", name), "utf8")
      : undefined;

  /** A request that is still in `asked`: the server states every state but this one. */
  const waiting = async (name: string): Promise<ToldModuleRequest | undefined> => {
    const [, id, verb, module] = ASKED.exec(name) ?? [];
    const file = await ifThere(stat(path.join(root ?? "", "asked", name)));
    return id === undefined || file === undefined
      ? undefined
      : {
          id,
          status: {
            at: `${file.mtime.toISOString().slice(0, 19)}Z`,
            blockedBy: null,
            format: 1,
            module: module ?? null,
            reason: null,
            state: "waiting",
            step: null,
            verb: verb as ModuleRequestVerb,
          },
        };
  };
  const status = async (id: string): Promise<ModuleRequestStatus | undefined> => {
    const text = await read(id);
    return text === undefined ? undefined : parseModuleRequestStatus(text);
  };
  const told = async (id: string): Promise<ModuleRequestStatus | undefined> => {
    if (!REQUEST_ID.test(id)) {
      return undefined;
    }
    // The server tells of a request before it takes it from `asked`. So one that is in neither was never
    // asked, or is long over, and one that was taken while this looked is told now.
    const asked = (await names("asked")).find(
      (name) => name.startsWith(`${id}.`) && ASKED.test(name),
    );
    const stated = await status(id);
    if (stated !== undefined || asked === undefined) {
      return stated;
    }
    const known = (await waiting(asked))?.status ?? (await status(id));
    if (known === undefined) {
      throw new Error("A request went away while it was read.");
    }
    return known;
  };

  return Object.freeze({
    async all() {
      const asked = (await names("asked")).filter((name) => ASKED.test(name));
      const known = new Map<string, ModuleRequestStatus>();
      for (const request of await Promise.all(asked.map(waiting))) {
        if (request !== undefined) {
          known.set(request.id, request.status);
        }
      }
      const stated = (await names("told")).filter((name) => REQUEST_ID.test(name));
      await Promise.all(
        stated.map(async (id) => {
          // It was there a moment ago, so one that is gone can't be read either.
          const text = await readFile(path.join(root ?? "", "told", id), "utf8");
          const status = parseModuleRequestStatus(text);
          if (status !== undefined) {
            known.set(id, status);
          }
        }),
      );
      // The server tells of a request before it takes it from `asked`: one taken meanwhile is told.
      if (asked.some((name) => !known.has(name.slice(0, name.indexOf("."))))) {
        throw new Error("A request went away while the requests were read.");
      }
      return [...known]
        .map(([id, status]) => ({ id, status }))
        .sort((left, right) => left.status.at.localeCompare(right.status.at));
    },
    async ask(id: string, request: ModuleRequest) {
      await writeFile(path.join(root ?? "", "asked", requestName(id, request)), "", {
        flag: "wx",
        mode: 0o600,
      });
    },
    async findings() {
      const text = await read("modules.json");
      return text === undefined ? undefined : parseModuleFindings(text);
    },
    listens: async () => (await read("ready")) !== undefined,
    told,
  });
}

/** Whether a request is still to be finished. */
export function isOpenModuleRequest(status: ModuleRequestStatus): boolean {
  return status.state === "waiting" || status.state === "working";
}
