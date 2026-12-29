import { readWayBack, type WayBack } from "./pairing.js";
import { isKitCode } from "./recovery-kit.js";

/**
 * What the page may ask of the installer, and what it hears (ADR 0135 §3). The page and its server are
 * always of the same version, so unlike the pairing messages these may change with every release.
 *
 * The server's side reads a request three times, each time as if nobody had read it before: the
 * connector and the installer's own reader (`apps/setup/src/read-request.ts`) with `readSetupRequest`,
 * and the installer with the checks it has for an answers file.
 */
export type SetupReach =
  | "church"
  | "cloudflare"
  /** The church's own names, web server or Cloudflare tunnel: setup never changes those. */
  | "network"
  | "router"
  | "server"
  | "trial"
  | "tunnel";

/** Where backups go, or are (ADR 0135 §9, §10), and the login for it. */
export interface BackupPlace {
  /** What the person knows it by: the name it was found under, or what they typed. */
  readonly label: string;
  /** Its name or address on the network. */
  readonly server: string;
  readonly folder: string;
  readonly username: string;
  readonly password: string;
}

/** What an installed server does for its owner alone (ADR 0135 §8). */
const OWNERS_WORK = ["backups", "cancel", "kit", "move", "place"] as const;
export type OwnersWork = (typeof OWNERS_WORK)[number];

/** Who can open it (ADR 0135 §6), and what that choice asks. */
export type SetupAddress =
  | { readonly reach: "church"; readonly name: string }
  | { readonly reach: "cloudflare"; readonly name: string; readonly zone: string }
  | { readonly reach: "network" | "router"; readonly address: string }
  | {
      readonly reach: "server";
      readonly address: string;
      readonly open: "anywhere" | "church";
    }
  | { readonly reach: "tunnel"; readonly address: string; readonly token: string };

export type SetupRequest =
  /** A new installation's. A trial has no more: it starts with it. */
  | ({ readonly ask: "reach" } & (SetupAddress | { readonly reach: "trial" }))
  /** Whether an address leads here on the church's own network, and what to add for it. */
  | { readonly ask: "network"; readonly address: string }
  /** What is left to add to the church's own web server or tunnel, and whether it leads here by now. */
  | { readonly ask: "own" }
  /** Another token for the church's own tunnel, or the first one for an installation that comes back. */
  | { readonly ask: "token"; readonly token: string }
  /** Tries a key from Cloudflare: the web addresses it opens. */
  | { readonly ask: "cloudflare"; readonly key: string }
  /** Whether an address leads here from the internet, and what to add for it. */
  | { readonly ask: "router"; readonly address: string }
  /** Whether the two ports for websites reach the server from outside. */
  | { readonly ask: "ports"; readonly address: string }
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
  | { readonly ask: "leave" }
  /** Looks for the newest backup that this kit opens there (ADR 0135 §10). */
  | ({ readonly ask: "find"; readonly code: string } & BackupPlace)
  /** The other backups there. */
  | { readonly ask: "older" }
  /** Another backup than the newest. */
  | { readonly ask: "run"; readonly run: string }
  /** Whether the server the backup is from still answers. */
  | { readonly ask: "old" }
  /** Nothing is heard of it, and the person says that it is switched off, and stays off. */
  | { readonly ask: "switched-off" }
  /** It does, and may: it stops once this one takes over. */
  | { readonly ask: "anyway" }
  /** Another web address for the backup that was found, or the one it had after all (ADR 0135 §10). */
  | ({ readonly ask: "address" } & SetupAddress)
  | { readonly ask: "same-address" }
  /** Brings back the backup that was found. */
  | { readonly ask: "restore" }
  /** Begins what only an owner may: with an owner's address and password, or with the recovery kit. */
  | {
      readonly ask: "owner";
      readonly what: OwnersWork;
      readonly email: string;
      readonly password: string;
    }
  | { readonly ask: "owner-kit"; readonly what: OwnersWork; readonly code: string }
  /** The move that was looked at: the last backup, and offline (ADR 0136 §3). */
  | { readonly ask: "move" }
  /** The backup place that is left doesn't answer, and the person says that it is gone for good. */
  | { readonly ask: "place-gone" }
  /** Not now: back to what this server can do. */
  | { readonly ask: "home" };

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

/** A web address with a domain, short enough for the second one that is made of it. */
export const isWebAddress = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 240 &&
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(value);

/** A key as Cloudflare makes them. */
export const isCloudflareKey = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{20,256}$/.test(value);

/** The token of a tunnel, which Cloudflare shows in a command: base64 of an object. */
export const isTunnelToken = (value: unknown): value is string =>
  typeof value === "string" && /^eyJ[A-Za-z0-9+/=_-]{40,2000}$/.test(value);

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
  cloudflare: { name: isNetworkName, zone: isWebAddress },
  network: { address: isWebAddress },
  router: { address: isWebAddress },
  server: { address: isWebAddress, open: (value) => value === "anywhere" || value === "church" },
  trial: {},
  tunnel: { address: isWebAddress, token: isTunnelToken },
};
const isReach = (value: unknown): value is SetupReach =>
  typeof value === "string" && Object.hasOwn(REACHES, value);

const PLACE: Fields = {
  folder: isStorageFolder,
  label: line(120),
  password: line(256),
  server: isStorageServer,
  username: line(256),
};
const isCode: Check = (value) => typeof value === "string" && isKitCode(value);
/** A backup's own name, which says when it was begun. */
const isRun = (value: unknown): value is string =>
  typeof value === "string" && /^\d{8}T\d{6}Z-[0-9a-f]{8}$/.test(value);

const isOwnersWork: Check = (value) => (OWNERS_WORK as readonly unknown[]).includes(value);

/** Every request there is, and all of its fields but those of the way of being reached. */
const REQUESTS: Readonly<Record<SetupRequest["ask"], Fields>> = {
  account: { email: line(254), password: line(1024) },
  address: { reach: (value) => isReach(value) && value !== "trial" },
  again: {},
  anyway: {},
  backups: PLACE,
  certificate: {},
  cloudflare: { key: isCloudflareKey },
  code: { code: isCode },
  find: { ...PLACE, code: isCode },
  home: {},
  kept: { last: (value) => typeof value === "string" && /^[A-Z2-7]{4}$/.test(value) },
  kit: {},
  leave: {},
  move: {},
  network: { address: isWebAddress },
  "no-backups": {},
  old: {},
  older: {},
  own: {},
  owner: { email: line(254), password: line(1024), what: isOwnersWork },
  "owner-kit": { code: isCode, what: isOwnersWork },
  "place-gone": {},
  ports: { address: isWebAddress },
  reach: { reach: isReach },
  restore: {},
  router: { address: isWebAddress },
  run: { run: isRun },
  "same-address": {},
  storage: {},
  "switched-off": {},
  token: { token: isTunnelToken },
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
    ...((ask === "reach" || ask === "address") && isReach(fields.reach)
      ? REACHES[fields.reach]
      : {}),
  };
  const names = Object.keys(checks);
  return Object.keys(fields).length === names.length &&
    names.every((name) => Object.hasOwn(fields, name) && checks[name]?.(fields[name]))
    ? ({ ask, ...fields } as SetupRequest)
    : undefined;
}

/** The connector's own request, which no page can make: a browser paired, and this is its way back. */
export type PairedRequest = { readonly ask: "paired" } & WayBack;

/** What the installer reads: a page's request, or the connector's own. */
export function readInstallerRequest(value: unknown): PairedRequest | SetupRequest | undefined {
  const { ask, ...fields } = record(value) ?? {};
  if (ask !== "paired") {
    return readSetupRequest(value);
  }
  const back = readWayBack(fields);
  return back && { ask, ...back };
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
  "tries",
  // About a key from Cloudflare. With `cloudflare`, it is Cloudflare that did not answer.
  "cloudflare",
  "key",
  "permission",
  "zones",
  // About the church's own web server or tunnel.
  "public",
  "tunnel",
  "web",
  // About a backup place that was tried.
  "already",
  "encryption",
  "folder",
  "login",
  "readonly",
  "several",
  "space",
  "unreachable",
  // About a backup to bring back.
  "backup",
  "empty",
  "history",
  "reach",
  "restore",
  "running",
  "terminal",
  "version",
  // About moving to another server.
  "no-backups",
  "no-kit",
  "owner",
  "unchecked",
  // About work that stopped.
  "address",
  "backups",
  "checks",
  "database",
  "disk",
  "download",
  "health",
  "interrupted",
  "old-place",
  "password",
  "place",
  "router",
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

const NAME_STATES: readonly unknown[] = ["ready", "missing", "elsewhere", "unknown"];
/** Where a name leads, seen from the internet. */
export interface PublicName {
  readonly name: string;
  readonly state: "ready" | "missing" | "elsewhere" | "unknown";
  /** The other server it leads to. */
  readonly at?: string;
}

/** What the church's domain and router need, and what is there already. */
export interface PublicNames {
  readonly names: readonly PublicName[];
  /** The server's own address, which the router forwards to. */
  readonly server: string;
  /** This network's address on the internet, when it could be found. */
  readonly public?: string;
  /** The domain the names belong in. */
  readonly zone?: string;
}

const PORT_STATES = ["ready", "waiting", "unknown"] as const;
type PortState = (typeof PORT_STATES)[number];
/** Whether each port reaches the server from outside. */
export type PublicPorts = Readonly<Record<"80" | "443", PortState>>;

const OWN_PARTS = [
  "allow",
  "ca",
  "caddyfile",
  "compose",
  "container",
  "name",
  "nginx",
  "restart",
  "service",
  "socket",
] as const;
/** One thing for the church to add on its own side, as the server wrote it. */
export interface OwnPart {
  readonly what: (typeof OWN_PARTS)[number];
  readonly lines: readonly string[];
}
/**
 * What a visitor finds at a name of the church's own. `certificate`: this installation, with one that is not
 * good everywhere. `unseen`: all is right here, and this server can't tell whether it is from the internet.
 */
export interface OwnName {
  readonly name: string;
  readonly state: PublicName["state"] | "certificate" | "unseen";
}
const OWN_STATES: readonly unknown[] = [...NAME_STATES, "certificate", "unseen"];
export interface OwnSide {
  readonly add: readonly OwnPart[];
  /** The page's, then its files'. `unknown`: it leads here, with a certificate that this server can't judge. */
  readonly names: readonly OwnName[];
  /** Whether the tunnel's own end here has reached Cloudflare. */
  readonly connected?: boolean;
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

/** A backup that can be brought back, and when it was made. */
export interface OlderBackup {
  readonly run: string;
  readonly at: string;
}

/** An answer, with what the request asked for in fields of its own. */
export type SetupAnswer =
  | {
      readonly ok: true;
      readonly certificate?: string;
      readonly kit?: KitPage;
      readonly names?: PublicNames;
      readonly older?: readonly OlderBackup[];
      readonly own?: OwnSide;
      readonly ports?: PublicPorts;
      readonly storage?: readonly StorageServer[];
      readonly zones?: readonly string[];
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

const isAddress = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f.:]{3,45}$/.test(value);

function readNames(value: unknown): PublicNames | undefined {
  const { names, public: own, server, zone } = record(value) ?? {};
  if (!Array.isArray(names) || !isAddress(server)) {
    return undefined;
  }
  const read = names.flatMap((one): PublicName[] => {
    const { at, name, state } = record(one) ?? {};
    return isWebAddress(name) && NAME_STATES.includes(state)
      ? [{ name, state: state as PublicName["state"], ...(isAddress(at) ? { at } : {}) }]
      : [];
  });
  return {
    names: read,
    server,
    ...(isAddress(own) ? { public: own } : {}),
    ...(isWebAddress(zone) ? { zone } : {}),
  };
}

function readPorts(value: unknown): PublicPorts | undefined {
  const { 80: web, 443: secure } = record(value) ?? {};
  const known = (state: unknown): state is PortState =>
    (PORT_STATES as readonly unknown[]).includes(state);
  return known(web) && known(secure) ? { "443": secure, "80": web } : undefined;
}

function readOwn(value: unknown): OwnSide | undefined {
  const { add, connected, names } = record(value) ?? {};
  if (!Array.isArray(add) || !Array.isArray(names)) {
    return undefined;
  }
  const read = names.flatMap((one): OwnName[] => {
    const { name, state } = record(one) ?? {};
    return isWebAddress(name) && OWN_STATES.includes(state)
      ? [{ name, state: state as OwnName["state"] }]
      : [];
  });
  // One that could not be read is not one that is ready.
  if (read.length !== 2 || names.length !== 2) {
    return undefined;
  }
  return {
    add: add.flatMap((one): OwnPart[] => {
      const { lines, what } = record(one) ?? {};
      return (OWN_PARTS as readonly unknown[]).includes(what) &&
        Array.isArray(lines) &&
        lines.every((text) => text === "" || line(400)(text))
        ? [{ lines, what: what as OwnPart["what"] }]
        : [];
    }),
    names: read,
    ...(typeof connected === "boolean" ? { connected } : {}),
  };
}

/** A moment as the installer writes one, in UTC. */
const isMoment = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) &&
  !Number.isNaN(Date.parse(value));

const readOlder = (value: unknown): OlderBackup[] | undefined =>
  Array.isArray(value)
    ? value.flatMap((backup) => {
        const { at, run } = record(backup) ?? {};
        return isRun(run) && isMoment(at) ? [{ at, run }] : [];
      })
    : undefined;

export function readSetupAnswer(value: unknown): SetupAnswer | undefined {
  const { certificate, free, kit, names, needed, ok, older, own, ports, problem, storage, zones } =
    record(value) ?? {};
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
  const publicNames = readNames(names);
  const publicPorts = readPorts(ports);
  const backups = readOlder(older);
  const side = readOwn(own);
  return {
    ok,
    ...(typeof certificate === "string" ? { certificate } : {}),
    ...(page ? { kit: page } : {}),
    ...(publicNames ? { names: publicNames } : {}),
    ...(backups ? { older: backups } : {}),
    ...(side ? { own: side } : {}),
    ...(publicPorts ? { ports: publicPorts } : {}),
    ...(found ? { storage: found } : {}),
    ...(Array.isArray(zones) ? { zones: zones.filter(isWebAddress) } : {}),
  };
}

const STAGES = [
  "start",
  "backups",
  "found",
  "working",
  "stopped",
  "account",
  "kit",
  "code",
  "ready",
  // On a server that has its installation: what can be done with it.
  "server",
  "plan",
  "moved",
  "replaced",
] as const;
export type SetupStage = (typeof STAGES)[number];
const JOBS = [
  "install",
  "account",
  "kit",
  "tunnel",
  "find",
  "restore",
  "takeover",
  "plan",
  "move",
  "cancel",
  "renew",
  "place",
] as const;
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
  /** Where it was before, when it gets another address as it is brought back. */
  readonly was?: string;
  /** Where backups go, as the person knows it. An installation without backups has none. */
  readonly place?: string;
  /** When the backup was made that is brought back. */
  readonly backup?: string;
  readonly old?: OldServer;
  /** Since when a silent one gives no sign of life, when that is known. */
  readonly heard?: string;
  /** Where that server's backups go by now, when it left this place for another: there are newer ones. */
  readonly newer?: string;
  /** What is new about where backups go: the place, or how this server signs in to the same one. */
  readonly change?: "another" | "same";
  /** Where backups were before, the last one first. */
  readonly earlier?: readonly EarlierPlace[];
  /** That one thing can be left as it is. */
  readonly home?: true;
  /** One of the server's own tasks, such as a backup, has to finish before this goes on. */
  readonly waits?: true;
  /** About how long nobody can use the installation while it moves. */
  readonly minutes?: number;
  /** Since when another server has been in charge of it. */
  readonly since?: string;
  /** One thing is done on a server that has its installation, which goes on meanwhile. */
  readonly installed?: true;
  /** Whether that installation has backups, and a kit that opens them. */
  readonly backups?: true;
  /** An owner had this opened from the Dashboard: a new kit then takes the old one, not a password. */
  readonly dashboard?: true;
  /** Whether an address that opens from anywhere can be chosen (ADR 0160 §3). */
  readonly anywhere?: true;
}

/** Backups that stayed where they were when the next ones went elsewhere, and what opens them. */
export interface EarlierPlace {
  /** An installation from before there were kits has two recovery records instead. */
  readonly kit?: number;
  readonly place: string;
  readonly until: string;
}

/** The server writes them as `<kit> <until> <place>`, comma separated. */
function readEarlier(value: unknown): EarlierPlace[] {
  const all =
    typeof value === "string"
      ? value.split(",").map((one) => {
          const [kit, until, place, ...rest] = one.split(" ");
          return rest.length === 0 ? { kit, place, until } : undefined;
        })
      : Array.isArray(value)
        ? value
        : [];
  return all.flatMap((one) => {
    const { kit, place, until } = record(one) ?? {};
    return isMoment(until) && line(400)(place)
      ? [
          {
            place: String(place),
            until,
            ...(/^[1-9]\d{0,3}$/.test(String(kit)) ? { kit: Number(kit) } : {}),
          },
        ]
      : [];
  });
}

const OLD_SERVERS = ["off", "running", "stops", "agreed", "silent", "switched-off"] as const;
/**
 * The server a backup is from. One that still runs has to be turned off first (`running`), or stops by
 * itself once this one takes over (`stops`), which the person can agree to (`agreed`). One that gives no
 * sign may still run (`silent`), until the person says that it is switched off (`switched-off`). `off` is
 * one that said so itself.
 */
export type OldServer = (typeof OLD_SERVERS)[number];

/** It becomes a link, so nothing but the address of a site. */
const isSite = (value: unknown): value is string =>
  typeof value === "string" && /^https:\/\/[a-z0-9.-]{1,253}(?::\d{1,5})?$/.test(value);

const isYes = (value: unknown): boolean => value === "yes" || value === true;

/**
 * How far setup is. The connector reads what the installer wrote, and the page reads what the connector
 * read, so this also takes what it gives.
 */
export function readSetupState(value: unknown): SetupState | undefined {
  const given = record(value) ?? {};
  const { address, backup, details, heard, job, minutes, old, place, problem, reach, since } =
    given;
  const { anywhere, backups, change, dashboard, home, installed, newer, stage, step, waits, was } =
    given;
  const earlier = readEarlier(given.earlier);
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
    ...(isSite(address) ? { address } : {}),
    ...(isSite(was) ? { was } : {}),
    ...(line(120)(place) ? { place: String(place) } : {}),
    ...(isMoment(backup) ? { backup } : {}),
    ...((OLD_SERVERS as readonly unknown[]).includes(old) ? { old: old as OldServer } : {}),
    ...(isMoment(heard) ? { heard } : {}),
    ...(line(400)(newer) ? { newer: String(newer) } : {}),
    ...(typeof change === "string" ? { change: change === "same" ? "same" : "another" } : {}),
    ...(earlier.length > 0 ? { earlier } : {}),
    ...(isYes(home) ? { home: true } : {}),
    ...(isYes(waits) ? { waits: true } : {}),
    ...(/^[1-9]\d{0,3}$/.test(String(minutes)) ? { minutes: Number(minutes) } : {}),
    ...(isMoment(since) ? { since } : {}),
    ...(isYes(installed) ? { installed: true } : {}),
    ...(isYes(backups) ? { backups: true } : {}),
    ...(isYes(dashboard) ? { dashboard: true } : {}),
    ...(anywhere === true ? { anywhere } : {}),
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
