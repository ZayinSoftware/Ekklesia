/**
 * What the page may ask of the installer, and what it hears (ADR 0135 §3). The page and its server are
 * always of the same version, so unlike the pairing messages these may change with every release.
 *
 * The server's side reads a request three times, each time as if nobody had read it before: the
 * connector and the installer's own reader (`apps/setup/src/read-request.ts`) with `readSetupRequest`,
 * and the installer with the checks it has for an answers file.
 */
export type SetupReach = "church" | "trial";

export type SetupRequest =
  /** The installation's choices, once: who can open it (ADR 0135 §6), and what that choice asks. */
  | { readonly ask: "install"; readonly reach: "church"; readonly name: string }
  | { readonly ask: "install"; readonly reach: "trial" }
  /** The first account. */
  | { readonly ask: "account"; readonly email: string; readonly password: string }
  /** What stopped, once more, with the same answers. */
  | { readonly ask: "again" }
  /** The certificate a device has to trust before it can open the installation. */
  | { readonly ask: "certificate" }
  /** Setup is over: nothing listens any more. */
  | { readonly ask: "leave" };

type Check = (value: unknown) => boolean;

/** One line of text. The other side hands it on, so nothing in it may end a line or a field. */
const line =
  (max: number): Check =>
  (value) =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    value.isWellFormed() &&
    !/[\p{Cc}\u2028\u2029]/u.test(value);

/**
 * One word of a name on the church's own network, which `.local` follows. Its files have a name of
 * their own, the word and `-files`, and a word of a name has at most 63 characters.
 */
export const isNetworkName = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9](?:[a-z0-9-]{0,55}[a-z0-9])?$/.test(value);

type Fields = Readonly<Record<string, Check>>;

/** What each way of being reached asks for. */
const REACHES: Readonly<Record<SetupReach, Fields>> = {
  church: { name: isNetworkName },
  trial: {},
};
const isReach = (value: unknown): value is SetupReach =>
  typeof value === "string" && Object.hasOwn(REACHES, value);

/** Every request there is, and all of its fields but those of the way of being reached. */
const REQUESTS: Readonly<Record<SetupRequest["ask"], Fields>> = {
  account: { email: line(254), password: line(1024) },
  again: {},
  certificate: {},
  install: { reach: isReach },
  leave: {},
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** A request with exactly its own fields, or nothing. */
export function readSetupRequest(value: unknown): SetupRequest | undefined {
  const { ask, ...fields } = record(value) ?? {};
  if (typeof ask !== "string" || !Object.hasOwn(REQUESTS, ask)) {
    return undefined;
  }
  const checks = {
    ...REQUESTS[ask as SetupRequest["ask"]],
    ...(ask === "install" && isReach(fields.reach) ? REACHES[fields.reach] : {}),
  };
  const names = Object.keys(checks);
  return Object.keys(fields).length === names.length &&
    names.every((name) => Object.hasOwn(fields, name) && checks[name]?.(fields[name]))
    ? ({ ask, ...fields } as SetupRequest)
    : undefined;
}

const PROBLEMS = [
  // About a request.
  "busy",
  "email",
  "name",
  "request",
  "server",
  "stage",
  // About work that stopped.
  "address",
  "backups",
  "checks",
  "database",
  "download",
  "health",
  "interrupted",
  "password",
] as const;
/** Why a request was refused, or work stopped: a word the page has a sentence for. */
export type SetupProblem = (typeof PROBLEMS)[number];

const isProblem = (value: unknown): value is SetupProblem =>
  (PROBLEMS as readonly unknown[]).includes(value);

/** An answer, with what the request asked for in fields of its own. */
export type SetupAnswer =
  | { readonly ok: true; readonly certificate?: string }
  | { readonly ok: false; readonly problem: SetupProblem };

export function readSetupAnswer(value: unknown): SetupAnswer | undefined {
  const { certificate, ok, problem } = record(value) ?? {};
  if (ok === false) {
    return { ok, problem: isProblem(problem) ? problem : "server" };
  }
  if (ok !== true) {
    return undefined;
  }
  return typeof certificate === "string" ? { certificate, ok } : { ok };
}

const STAGES = ["start", "working", "stopped", "account", "ready"] as const;
export type SetupStage = (typeof STAGES)[number];
const JOBS = ["install", "account"] as const;
export type SetupJob = (typeof JOBS)[number];

/** How far setup is, as the server knows it. The page shows this, and keeps nothing of its own. */
export interface SetupState {
  readonly stage: SetupStage;
  /** The work under way, or stopped. */
  readonly job?: SetupJob;
  /** The installer's own name for the step it is at. */
  readonly step?: string;
  readonly problem?: SetupProblem;
  /** The installer's own sentence about the problem. */
  readonly details?: string;
  readonly reach?: SetupReach;
  /** Where the installation is, or will be. */
  readonly address?: string;
}

export function readSetupState(value: unknown): SetupState | undefined {
  const { address, details, job, problem, reach, stage, step } = record(value) ?? {};
  if (!(STAGES as readonly unknown[]).includes(stage)) {
    return undefined;
  }
  return {
    stage: stage as SetupStage,
    ...((JOBS as readonly unknown[]).includes(job) ? { job: job as SetupJob } : {}),
    ...(typeof step === "string" && /^[a-z-]{1,40}$/.test(step) ? { step } : {}),
    ...(isProblem(problem) ? { problem } : {}),
    ...(typeof details === "string" ? { details: details.slice(0, 600) } : {}),
    ...(isReach(reach) ? { reach } : {}),
    // It becomes a link, so nothing but the address of a site.
    ...(typeof address === "string" && /^https:\/\/[a-z0-9.-]{1,253}(?::\d{1,5})?$/.test(address)
      ? { address }
      : {}),
  };
}

/** The messages on the encrypted channel, once the browser is the one doing the setup. */
export interface Asked {
  readonly kind: "ask";
  /** Counted by the browser: the answer has the same. */
  readonly id: number;
  readonly request: SetupRequest;
}
export interface Answered {
  readonly kind: "answer";
  readonly id: number;
  readonly answer: SetupAnswer;
}
/** Sent when the browser arrives, and each time it changes. */
export interface StateChanged {
  readonly kind: "state";
  readonly state: SetupState;
}

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;

export function readAsked(message: unknown): Asked | undefined {
  const { id, kind, request: asked } = record(message) ?? {};
  const request = readSetupRequest(asked);
  return kind === "ask" && isId(id) && request ? { id, kind, request } : undefined;
}

/** What a server says after `ready`. */
export function readServerMessage(message: unknown): Answered | StateChanged | undefined {
  const { answer: answered, id, kind, state: said } = record(message) ?? {};
  if (kind === "answer") {
    const answer = readSetupAnswer(answered);
    return isId(id) && answer ? { answer, id, kind } : undefined;
  }
  const state = kind === "state" ? readSetupState(said) : undefined;
  return state && { kind: "state", state };
}
