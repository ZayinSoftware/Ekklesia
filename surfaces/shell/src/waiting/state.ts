/**
 * What the installer says about a change of this server, as the waiting page shows it (ADR 0152 §9).
 *
 * The installer writes it into one small file, which the page can only read. It holds a few words from
 * the fixed lists below, a moment, and a number of seconds: no version, no name, no path and no reason,
 * because everyone who opens the church's address sees the page. Anything else in it is no state at all,
 * and the page then says only that the server is coming back.
 */
export const WAITING_STATE_FORMAT = "ekklesia-waiting";
export const WAITING_STATE_VERSION = 1;

/** On what an open Dashboard is answered with in the API's place, when it is away for an update: minutes, not seconds. */
export const WAITING_UPDATE_HEADER = "ekklesia-updating";

/** Everything a waiting page keeps in memory of one file. */
export const WAITING_STATE_MAX_BYTES = 1024;

export const UPDATE_STAGES = Object.freeze(["backup", "installing", "checking"] as const);
export const UNDO_STAGES = Object.freeze(["stopping", "putting-back", "checking"] as const);
export type UpdateStage = (typeof UPDATE_STAGES)[number];
export type UndoStage = (typeof UNDO_STAGES)[number];

/** How far it is, in the words that the waiting page and Settings → System both say it in. */
export const STAGE_WORDS: Readonly<Record<UndoStage | UpdateStage, string>> = Object.freeze({
  backup: "Making a backup",
  checking: "Checking",
  installing: "Installing",
  "putting-back": "Putting back",
  stopping: "Stopping",
});

/** On what the waiting page says of itself, for an open page of the Dashboard: `updating backup`, or only `stuck`. */
export const WAITING_NOW_HEADER = "ekklesia-waiting";

export interface WaitingNow {
  readonly name: WaitingState["name"];
  readonly stage?: UndoStage | UpdateStage;
}

export function waitingNow(state: WaitingState): string {
  return "stage" in state ? `${state.name} ${state.stage}` : state.name;
}

/** Reads that header. Nothing when it isn't there; what isn't known says only that the server is coming back. */
export function parseWaitingNow(value: string | null): WaitingNow | undefined {
  if (value === null) {
    return undefined;
  }
  const [name, stage] = value.split(" ");
  switch (name) {
    case "updating": {
      const at = oneOf(UPDATE_STAGES, stage);
      return at === undefined ? { name } : { name, stage: at };
    }
    case "undoing": {
      const at = oneOf(UNDO_STAGES, stage);
      return at === undefined ? { name } : { name, stage: at };
    }
    case "stuck":
    case "updated":
    case "undone":
      return { name };
    default:
      return { name: "restarting" };
  }
}

export type WaitingState =
  /** The platform is being updated. `readyAt` is an estimate, in milliseconds since the epoch. */
  | { readonly name: "updating"; readonly stage: UpdateStage; readonly readyAt: number | null }
  /** The update didn't work, and the version before is being put back. */
  | { readonly name: "undoing"; readonly stage: UndoStage }
  /** Putting it back has not worked yet. The server goes on trying. */
  | { readonly name: "stuck" }
  /** The update stays. The server is about to answer again. */
  | { readonly name: "updated"; readonly readyAt: number | null }
  /** The version before is back, and runs. The server is about to answer again. */
  | { readonly name: "undone" }
  /** The server starts again, for a change of its modules. */
  | { readonly name: "restarting"; readonly readyAt: number | null };

/** What is shown when the installer's file is missing, or isn't what an installer writes. */
export const WAITING_STATE_UNKNOWN: WaitingState = Object.freeze({
  name: "restarting",
  readyAt: null,
});

/** No change of a server takes longer than this. */
const LONGEST_SECONDS = 24 * 60 * 60;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;

function oneOf<Word extends string>(words: readonly Word[], value: unknown): Word | undefined {
  return words.find((word) => word === value);
}

/** `since` and `seconds` as the moment by which the server should be back. `undefined` when they
 * aren't what an installer writes. */
function estimate(since: unknown, seconds: unknown): number | null | undefined {
  if (seconds === null) {
    return null;
  }
  if (
    typeof since !== "string" ||
    !MOMENT.test(since) ||
    typeof seconds !== "number" ||
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > LONGEST_SECONDS
  ) {
    return undefined;
  }
  const began = Date.parse(since);
  return Number.isNaN(began) ? undefined : began + seconds * 1000;
}

/** Reads the installer's file. Never throws. */
export function parseWaitingState(text: string): WaitingState {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return WAITING_STATE_UNKNOWN;
  }
  if (typeof value !== "object" || value === null) {
    return WAITING_STATE_UNKNOWN;
  }
  const file = value as Record<string, unknown>;
  if (file.format !== WAITING_STATE_FORMAT || file.version !== WAITING_STATE_VERSION) {
    return WAITING_STATE_UNKNOWN;
  }
  switch (file.state) {
    case "updating": {
      const stage = oneOf(UPDATE_STAGES, file.stage);
      const readyAt = estimate(file.since, file.seconds);
      return stage === undefined || readyAt === undefined
        ? WAITING_STATE_UNKNOWN
        : { name: "updating", readyAt, stage };
    }
    case "undoing": {
      const stage = oneOf(UNDO_STAGES, file.stage);
      return stage === undefined ? WAITING_STATE_UNKNOWN : { name: "undoing", stage };
    }
    case "stuck":
    case "undone":
      return { name: file.state };
    case "restarting":
    case "updated": {
      const readyAt = estimate(file.since, file.seconds);
      return readyAt === undefined ? WAITING_STATE_UNKNOWN : { name: file.state, readyAt };
    }
    default:
      return WAITING_STATE_UNKNOWN;
  }
}
