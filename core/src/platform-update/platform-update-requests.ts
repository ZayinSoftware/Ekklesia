import { randomBytes } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { REQUEST_ID } from "../host/told-document.js";
import {
  PLATFORM_UPDATE_FORMAT,
  type PlatformUpdate,
  type PlatformUpdateRequestStatus,
  type PlatformUpdateVerb,
  parsePlatformUpdate,
  parsePlatformUpdateRequestStatus,
} from "./platform-update.js";

/** Everything the API can ask of the server about the platform's own version (ADR 0152 §2). */
export type PlatformUpdateRequest =
  | { readonly verb: "platform-look" }
  | {
      readonly verb: "platform-now";
      readonly digest: string;
      /** Whether whoever else is signed in is told first: it then begins two minutes later. */
      readonly notice: boolean;
    }
  | { readonly verb: "platform-at"; readonly digest: string; readonly at: Date }
  | { readonly verb: "platform-cancel"; readonly plan: string };

/** How far ahead an update can be planned. The server holds a request to it, too. */
export const PLATFORM_UPDATE_AHEAD_MS = 48 * 60 * 60 * 1000;

/**
 * How the API has this server look for a newer version of the platform, update to it, or not, and what it is
 * told. `deploy/ekklesia-install` is the other side: `maintenance modules`, `maintenance update-prepare` and
 * `maintenance update-planned`. The API can't name a version, a file or a command, only an offer that the server
 * made.
 *
 * What isn't there is answered as that. What can't be read is an error, which may name a path.
 */
export interface PlatformUpdateRequests {
  /** What this server tells; `undefined` where it tells nothing: a deployment without the installer or
   * without systemd, or a development build. Nothing can be asked there. */
  state(): Promise<PlatformUpdate | undefined>;
  /** Asks, under an id of {@link newPlatformUpdateRequestId}'s. Answers, too, when that failed and the server has
   * the request all the same. */
  ask(id: string, request: PlatformUpdateRequest): Promise<void>;
  /** Whether the server has yet to take something that was asked, but for a look. */
  waiting(): Promise<boolean>;
  /** Answers that the security audit has how this one ended (`PlatformUpdate.ended`). Again, too: the server
   * keeps it until it has read this. */
  recorded(plan: string): Promise<void>;
  /** Whether the server has this request, or has taken it: for a week it tells what became of each. */
  knows(id: string): Promise<boolean>;
  /** Where one request stands; `undefined` for one this server doesn't know. */
  told(id: string): Promise<PlatformUpdateRequestStatus | undefined>;
}

export function newPlatformUpdateRequestId(): string {
  return randomBytes(16).toString("hex");
}

/** A moment as a part of a request's name: `20261230T090000Z`. */
function nameOf(moment: Date): string {
  return `${moment.toISOString().slice(0, 19).replaceAll(/[-:]/gu, "")}Z`;
}

function requestName(id: string, request: PlatformUpdateRequest): string {
  switch (request.verb) {
    case "platform-look":
      return `${id}.${request.verb}`;
    case "platform-now":
      return `${id}.${request.verb}.${request.digest}.${request.notice ? "notice" : "at-once"}`;
    case "platform-at":
      return `${id}.${request.verb}.${request.digest}.${nameOf(request.at)}`;
    case "platform-cancel":
      return `${id}.${request.verb}.${request.plan}`;
  }
}

/** What the API answers to an end that it was told, beside what it asks: it asks for nothing. */
const RECORDED = "platform-recorded";

const ASKED = /^([0-9a-f]{32})\.(platform-(?:look|now|at|cancel))(?:\.|$)/u;

/** `directory` is the one that modules are asked about in, too (`createModuleRequests`): what the API asks is
 * an empty file whose name is all of it. */
export function createPlatformUpdateRequests(
  directory: string | undefined,
): PlatformUpdateRequests {
  const root = directory !== undefined && path.isAbsolute(directory) ? directory : undefined;
  const names = async (part: "asked" | "told"): Promise<readonly string[]> =>
    root === undefined ? [] : readdir(path.join(root, part));
  // Looked for in the list first: to a read alone, a directory that is gone for a moment is the same as a file
  // that isn't in it.
  const read = async (name: string): Promise<string | undefined> =>
    (await names("told")).includes(name)
      ? readFile(path.join(root ?? "", "told", name), "utf8")
      : undefined;
  const stated = async (id: string): Promise<PlatformUpdateRequestStatus | undefined> => {
    const text = await read(id);
    return text === undefined ? undefined : parsePlatformUpdateRequestStatus(text);
  };

  const leave = (name: string) =>
    writeFile(path.join(root ?? "", "asked", name), "", { flag: "wx", mode: 0o600 });

  // In this order: the server tells of a request before it takes it from `asked`.
  const knows = async (id: string): Promise<boolean> =>
    (await names("asked")).some((name) => name.startsWith(`${id}.`) && ASKED.test(name)) ||
    (await names("told")).includes(id);

  return Object.freeze({
    async ask(id: string, request: PlatformUpdateRequest) {
      try {
        await leave(requestName(id, request));
      } catch (error) {
        if (!(await knows(id).catch(() => false))) {
          throw error;
        }
      }
    },
    knows,
    async waiting() {
      return (await names("asked")).some((name) => {
        const verb = ASKED.exec(name)?.[2];
        return verb !== undefined && verb !== "platform-look";
      });
    },
    async recorded(plan: string) {
      await leave(`${plan}.${RECORDED}`).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") {
          throw error;
        }
      });
    },
    async state() {
      const text = (await names("told")).includes("ready") ? await read("update.json") : undefined;
      return text === undefined ? undefined : parsePlatformUpdate(text);
    },
    async told(id: string): Promise<PlatformUpdateRequestStatus | undefined> {
      if (!REQUEST_ID.test(id)) {
        return undefined;
      }
      // The server tells of a request before it takes it from `asked`. So one that is in neither was never
      // asked, or is long over, and one that was taken while this looked is told now.
      const asked = (await names("asked")).find(
        (name) => name.startsWith(`${id}.`) && ASKED.test(name),
      );
      const status = await stated(id);
      if (status !== undefined || asked === undefined) {
        return status;
      }
      const file = await stat(path.join(root ?? "", "asked", asked)).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") {
            return undefined;
          }
          throw error;
        },
      );
      if (file === undefined) {
        const known = await stated(id);
        if (known === undefined) {
          throw new Error("A request went away while it was read.");
        }
        return known;
      }
      const at = `${file.mtime.toISOString().slice(0, 19)}Z`;
      const verb = ASKED.exec(asked)?.[2] as PlatformUpdateVerb;
      return { at, format: PLATFORM_UPDATE_FORMAT, reason: null, state: "waiting", verb };
    },
  });
}
