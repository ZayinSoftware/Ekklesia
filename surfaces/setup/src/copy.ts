import type { KitValue, OwnPart, SetupProblem, SetupState } from "@ekklesia/setup-link";
import type { SetupView } from "./setup-session.js";

type Trouble = Extract<SetupView, { kind: "trouble" }>["problem"];

interface TroubleCopy {
  readonly title: string;
  readonly advice: (at: string) => string;
  readonly action?: string;
}

/** What each kind of trouble is called, and the one thing to do about it. */
export const TROUBLE: Readonly<Record<Trouble, TroubleCopy>> = {
  busy: {
    advice: () => "Try again in a moment.",
    title: "Another device is using the code",
  },
  elsewhere: {
    action: "Use this one",
    advice: () => "Setup goes on there.",
    title: "Open in another tab",
  },
  lost: {
    advice: (at) => `Check that the server is on, and that this device is on the network of ${at}.`,
    title: "The connection was lost",
  },
  storage: {
    advice: () => "Leave private browsing, or use another browser.",
    title: "This browser won't keep the connection",
  },
  unreachable: {
    advice: (at) =>
      `This device has to be on the same network as ${at}. Guest Wi-Fi is often a separate one.`,
    title: "Can't reach the server",
  },
  unsupported: {
    advice: () => "Use another browser. On an iPhone, Lockdown Mode can also be the reason.",
    title: "This browser can't connect",
  },
};

export const CODE_PROBLEM = {
  ended: "This code no longer works. Run the command on the server again for a new one.",
  incomplete: "The code has 8 characters.",
  mismatch: "That code doesn't match.",
} as const;

interface ProblemCopy {
  readonly title: string;
  readonly advice: string;
  readonly action?: string;
}

/** Why work stopped (ADR 0135 §11). Every one can be tried again: the installer goes on where it was. */
export const PROBLEM: Readonly<Partial<Record<SetupProblem, ProblemCopy>>> &
  Readonly<{ server: ProblemCopy }> = {
  address: {
    advice: "Something else on this server may be using the ports for websites.",
    title: "The web address didn't start",
  },
  backup: {
    advice: "Choose an older one.",
    title: "This backup can't be brought back",
  },
  backups: {
    advice: "Nothing was lost. Check that the backup place is on.",
    title: "Backups aren't ready",
  },
  checks: {
    advice: "Nothing was changed.",
    title: "This server isn't ready yet",
  },
  busy: {
    advice: "Try again in a minute.",
    title: "This server is still stopping",
  },
  cloudflare: {
    advice: "Nothing was lost.",
    title: "Cloudflare didn't let it finish",
  },
  database: {
    advice: "Nothing was lost.",
    title: "The database isn't ready",
  },
  disk: {
    advice: "Nothing was lost. Make some room on it, then try again.",
    title: "This server's disk is full",
  },
  download: {
    advice: "Check that the server has internet, and enough free space.",
    title: "The download didn't finish",
  },
  empty: {
    advice: "Look in another folder, or on other storage.",
    title: "There are no backups there",
  },
  health: {
    advice: "Everything is in place, but not everything is running.",
    title: "The last check didn't pass",
  },
  history: {
    advice: "Its record of who changed what isn't whole. Choose an older one.",
    title: "This backup didn't pass its check",
  },
  interrupted: {
    action: "Continue",
    advice: "Nothing was lost. It goes on where it stopped.",
    title: "The server was interrupted",
  },
  kit: {
    advice: "Use the kit that was made for them.",
    title: "This kit doesn't open these backups",
  },
  "no-backups": {
    advice: "They bring everything to the new server.",
    title: "There are no backups yet",
  },
  "no-kit": {
    advice: "Make one first: the new server opens the backups with it.",
    title: "There is no recovery kit yet",
  },
  "old-place": {
    advice: "Turn it on, so it can be told that backups go elsewhere.",
    title: "The old backup place doesn't answer",
  },
  place: {
    advice: "Check that it's on, or choose another place.",
    title: "The backup place isn't ready",
  },
  reach: {
    advice: "What was tried there can't be brought back.",
    title: "This backup is from a trial",
  },
  restore: {
    advice: "Nothing was lost.",
    title: "Not everything could be put back",
  },
  router: {
    advice: "Check the two names, and the two ports on your router.",
    title: "The web address doesn't lead here yet",
  },
  running: {
    action: "Look for its newest backup",
    advice: "So this one didn't take over. Nothing was lost.",
    title: "The other server is running again",
  },
  server: {
    advice: "Nothing was lost.",
    title: "Something went wrong on the server",
  },
  terminal: {
    advice: "Restore it in the server's terminal.",
    title: "This backup is from before this page",
  },
  tunnel: {
    advice: "Nothing was lost.",
    title: "Your tunnel didn't start",
  },
  unchecked: {
    advice: "This happens by itself, and can take an hour.",
    title: "The first backup isn't checked yet",
  },
  version: {
    advice: "It was made by a test version. Restore it with exactly the same one.",
    title: "Another version made this backup",
  },
};

/** One of the server's own tasks is first: a backup, or a look for modules. */
export const WAITS = "The server is still busy with something else. This goes on after it.";

/** The one line for a server (ADR 0135 §2), as `setup` at the top of this repository says it. */
export const SETUP_LINE =
  "curl -fsSL https://raw.githubusercontent.com/ZayinSoftware/Ekklesia/main/setup | sudo bash";

/** What is true whatever stopped a restore, and until the new server takes the address over. */
export const BACKUP_FINE = "Your backup is fine.";
export const canReturn = (state: SetupState): string =>
  `The ${whichServer(state)} server can also go back on.`;

/** What the server is called that the backup is from. On the old server itself, it is the other one. */
export function whichServer(state: SetupState): string {
  return state.since === undefined ? "old" : "other";
}

/** The one choice that Cloudflare's form can't be given beforehand, in its own words (ADR 0109 §3). */
export const KEY_FOR_ONE = "At Cloudflare, choose “Specified Domains” and only your web address.";

/** What is wrong with a key from Cloudflare (ADR 0135 §6). */
export const KEY_PROBLEM: Readonly<Partial<Record<SetupProblem, string>>> = {
  cloudflare: "Cloudflare didn't answer. Try again in a moment.",
  key: "Cloudflare doesn't accept this key.",
  permission: "This key can't do everything that's needed. Get a new one.",
  zones: "This key opens no web address. Add one at Cloudflare first.",
};

/** What is wrong with a backup place, when no single field is (ADR 0135 §9). */
export const PLACE_PROBLEM: Readonly<
  Partial<
    Record<
      SetupProblem,
      (at: string, refusal: { free?: string; needed?: string }) => { title: string; advice: string }
    >
  >
> = {
  already: (at) => ({
    advice: "With this user name and password. There's nothing to change.",
    title: `Backups go to ${at} already`,
  }),
  empty: () => ({
    advice: "Look in another folder, or on other storage.",
    title: "There are no backups in this folder",
  }),
  encryption: (at) => ({
    advice: "Turn on SMB 3 encryption there, or choose another place.",
    title: `${at} can't keep the connection private`,
  }),
  kit: () => ({
    advice: "Use the kit that was made for them, or look in another folder.",
    title: "This kit doesn't open the backups there",
  }),
  readonly: (at) => ({
    advice: "Let this user change files in the folder, or use another user.",
    title: `This user can't save files on ${at}`,
  }),
  space: (at, { free, needed }) => ({
    advice: free ? `It has ${free} free. Backups need ${needed}.` : "Make some room there.",
    title: `${at} doesn't have enough space`,
  }),
  unreachable: (at) => ({
    advice: "Check that it's on.",
    title: `${at} didn't answer`,
  }),
};

export const PLACE_FIELD = {
  folder: "Use letters, numbers, dots and dashes.",
  login: "The user name or password isn't right.",
  loginOfKit: "The kit's login no longer works. Write the new one on your kit too.",
  noFolder: (at: string, folder: string) =>
    `${at} has no folder named ${folder}. Make it there, or type another.`,
  noServer: "Nothing answered. Check the name or address.",
  password: "Enter the password.",
  server: "Enter its name or address.",
  several: "More than one device has this name. Enter its address.",
  username: "Enter the user name.",
} as const;

const ORDINAL = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th"] as const;

export const KIT_PROBLEM = {
  code: "That's another kit.",
  file: "That isn't a recovery kit. Choose the PDF, or type the code.",
  groups: (wrong: readonly number[]) =>
    `Check the ${wrong.map((place) => ORDINAL[place]).join(" and ")} group${wrong.length > 1 ? "s" : ""}`,
  last: "That's not how this kit ends. Check your copy.",
  short: "The last four characters of the code.",
} as const;

const KIT_VALUE: Readonly<Record<KitValue, string>> = {
  address: "address",
  password: "password",
  share: "backup place",
  username: "user name",
};
/** What the kit's page has a line for, because its letters can't be printed. */
export const writeByHand = (values: readonly KitValue[]): string =>
  `Write your ${values.map((value) => KIT_VALUE[value]).join(" and ")} on the kit by hand. It has letters the kit can't show.`;

/** Why a request was not taken. */
export const REFUSED: Readonly<Partial<Record<SetupProblem, string>>> &
  Readonly<{ server: string }> = {
  address: "Something else on this server uses the ports for websites.",
  busy: "The server is still busy. Try again in a moment.",
  login: "The email or password isn't right.",
  name: "The names don't lead here yet.",
  owner: "It has been a while. Confirm it's you again.",
  public: "Your web server is open to the internet. Let it listen on the church's network only.",
  running: "The old server is still running.",
  server: "The server couldn't do that. Try again.",
  tries: "That was wrong too often. Wait 15 minutes.",
  web: "Neither Caddy nor nginx was found on this server.",
};

/** What a church adds to its own web server (ADR 0135 §6). */
export const OWN_PART: Readonly<Record<OwnPart["what"], string>> = {
  allow: "Let your web server in",
  ca: "Trust this certificate",
  caddyfile: "Add to your Caddyfile",
  compose: "Add to its Compose file",
  container: "Start its container with this",
  name: "Name",
  nginx: "Add to your nginx sites",
  restart: "Restart it",
  service: "Service",
  socket: "Send both names here",
};

/** What is still missing at a name of the church's own. */
export const OWN_WAITS: Readonly<
  Record<"certificate" | "elsewhere" | "missing", (name: string) => string>
> = {
  certificate: (name) => `Devices don't trust the certificate of ${name} yet`,
  elsewhere: (name) => `Something else answers at ${name}`,
  missing: (name) => `Waiting for ${name}`,
};

export const PASSWORD_HINT = {
  good: "Long enough",
  long: "At most 128 characters.",
  short: "At least 15 characters. A few unrelated words work well.",
} as const;

export const NAME_PROBLEM = {
  address: "A web address, such as app.yourchurch.org.",
  key: "Paste the key from Cloudflare.",
  token: "Paste the token of your tunnel.",
  taken: "Another device already uses this name.",
  used: "Something else already uses this address.",
  wrong: "Use letters, numbers and dashes.",
} as const;

/** What a trial is not (ADR 0125 §5), said before it starts. */
export const TRIAL_LIMITS = [
  "Not for your church's real data",
  "Opens only on this network",
  "Each phone and computer has to trust it once",
  "Stops if this server's address changes",
  "Can't become the real one later",
] as const;
