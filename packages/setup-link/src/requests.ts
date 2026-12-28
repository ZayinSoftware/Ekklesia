import { isKitCode } from "./recovery-kit.js";

/**
 * What the page may ask of the installer, and what it hears (ADR 0135 §3). The page and its server are
 * always of the same version, so unlike the pairing messages these may change with every release.
 *
 * The server's side reads a request three times, each time as if nobody had read it before: the
 * connector and the installer's own reader (`apps/setup/src/read-request.ts`) with `readSetupRequest`,
 * and the installer with the checks it has for an answers file.
 */
export type SetupReach = "church" | "trial";

/** Where backups go (ADR 0135 §9), and the login for it. */
export interface BackupPlace {
  /** What the person knows it by: the name it was found under, or what they typed. */
  readonly label: string;
  /** Its name or address on the network. */
  readonly server: string;
  readonly folder: string;
  readonly username: string;
  readonly password: string;
}

export type SetupRequest =
  /** Who can open it (ADR 0135 §6), and what that choice asks. A trial has no more: it starts with it. */
  | { readonly ask: "reach"; readonly reach: "church"; readonly name: string }
  | { readonly ask: "reach"; readonly reach: "trial" }
  /** The network storage that says it is there. */
  | { readonly ask: "storage" }
  /** Tries the place, and starts the installation with it. */
  | ({ readonly ask: "backups" } & BackupPlace)
  /** Starts the installation without backups. */
  | { readonly ask: "no-backups" }
  /** The first account. */
  | { readonly ask: "account"; readonly email: string; readonly password: string }
  /** The recovery kit's page (ADR 0135 §7), until a copy of it is known to be kept. */
  | { readonly ask: "kit" }
  /** The last group on the person's copy: from here on the kit opens the backups. */
  | { readonly ask: "kept"; readonly last: string }
  /** The whole code, from the copy: the server forgot it before it was done with it. */
  | { readonly ask: "code"; readonly code: string }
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

/** A name or address, as `deploy/ekklesia-install` takes it in an answers file. */
export const isStorageServer = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(value);

/** A shared folder, and any folders in it. */
export const isStorageFolder = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[A-Za-z0-9._-]{1,80}(?:\/[A-Za-z0-9._-]{1,80}){0,8}$/.test(value) &&
  !value.split("/").some((part) => part === "." || part === "..");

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
  backups: {
    folder: isStorageFolder,
    label: line(120),
    password: line(256),
    server: isStorageServer,
    username: line(256),
  },
  certificate: {},
  code: { code: (value) => typeof value === "string" && isKitCode(value) },
  kept: { last: (value) => typeof value === "string" && /^[A-Z2-7]{4}$/.test(value) },
  kit: {},
  leave: {},
  "no-backups": {},
  reach: { reach: isReach },
  storage: {},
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
    ...(ask === "reach" && isReach(fields.reach) ? REACHES[fields.reach] : {}),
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
  "kit",
  "name",
  "request",
  "server",
  "stage",
  // About a backup place that was tried.
  "encryption",
  "folder",
  "login",
  "readonly",
  "several",
  "space",
  "unreachable",
  // About work that stopped.
  "address",
  "backups",
  "checks",
  "database",
  "download",
  "health",
  "interrupted",
  "password",
  "place",
] as const;
/** Why a request was refused, or work stopped: a word the page has a sentence for. */
export type SetupProblem = (typeof PROBLEMS)[number];

const isProblem = (value: unknown): value is SetupProblem =>
  (PROBLEMS as readonly unknown[]).includes(value);

/** Network storage, by the name it gives itself. */
export interface StorageServer {
  readonly name: string;
  readonly address: string;
}

const KIT_VALUES = ["address", "share", "username", "password"] as const;
/** A value of the kit's page. */
export type KitValue = (typeof KIT_VALUES)[number];

export interface KitPage {
  readonly number: number;
  /** The PDF, in base64. */
  readonly pdf: string;
  /** What its fonts can't write: the page has a line for it. */
  readonly byHand: readonly KitValue[];
}

/** An answer, with what the request asked for in fields of its own. */
export type SetupAnswer =
  | {
      readonly ok: true;
      readonly certificate?: string;
      readonly kit?: KitPage;
      readonly storage?: readonly StorageServer[];
    }
  | {
      readonly ok: false;
      readonly problem: SetupProblem;
      /** For too little space: what there is, and what backups need, in words. */
      readonly free?: string;
      readonly needed?: string;
    };

function readKitPage(value: unknown): KitPage | undefined {
  const { byHand, number, pdf } = record(value) ?? {};
  return Number.isSafeInteger(number) &&
    typeof pdf === "string" &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(pdf) &&
    Array.isArray(byHand)
    ? { byHand: KIT_VALUES.filter((name) => byHand.includes(name)), number: Number(number), pdf }
    : undefined;
}

const readStorage = (value: unknown): StorageServer[] | undefined =>
  Array.isArray(value)
    ? value.flatMap((found) => {
        const { address, name } = record(found) ?? {};
        return isStorageServer(address) && line(120)(name) ? [{ address, name: String(name) }] : [];
      })
    : undefined;

export function readSetupAnswer(value: unknown): SetupAnswer | undefined {
  const { certificate, free, kit, needed, ok, problem, storage } = record(value) ?? {};
  if (ok === false) {
    return {
      ok,
      problem: isProblem(problem) ? problem : "server",
      ...(line(20)(free) && line(20)(needed) ? { free: String(free), needed: String(needed) } : {}),
    };
  }
  if (ok !== true) {
    return undefined;
  }
  const page = readKitPage(kit);
  const found = readStorage(storage);
  return {
    ok,
    ...(typeof certificate === "string" ? { certificate } : {}),
    ...(page ? { kit: page } : {}),
    ...(found ? { storage: found } : {}),
  };
}

const STAGES = [
  "start",
  "backups",
  "working",
  "stopped",
  "account",
  "kit",
  "code",
  "ready",
] as const;
export type SetupStage = (typeof STAGES)[number];
const JOBS = ["install", "account", "kit"] as const;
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
  /** Where backups go, as the person knows it. An installation without backups has none. */
  readonly place?: string;
}

export function readSetupState(value: unknown): SetupState | undefined {
  const { address, details, job, place, problem, reach, stage, step } = record(value) ?? {};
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
    ...(line(120)(place) ? { place: String(place) } : {}),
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
