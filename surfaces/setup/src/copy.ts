import type { KitValue, SetupProblem } from "@ekklesia/setup-link";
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
  backups: {
    advice: "Nothing was lost. Check that the backup place is on.",
    title: "Backups aren't ready",
  },
  checks: {
    advice: "Nothing was changed.",
    title: "This server isn't ready yet",
  },
  cloudflare: {
    advice: "Nothing was lost.",
    title: "Cloudflare didn't let it finish",
  },
  database: {
    advice: "Nothing was lost.",
    title: "The database isn't ready",
  },
  download: {
    advice: "Check that the server has internet, and enough free space.",
    title: "The download didn't finish",
  },
  health: {
    advice: "Everything is in place, but not everything is running.",
    title: "The last check didn't pass",
  },
  interrupted: {
    action: "Continue",
    advice: "Nothing was lost. It goes on where it stopped.",
    title: "The server was interrupted",
  },
  place: {
    advice: "Check that it's on, or choose another place.",
    title: "The backup place isn't ready",
  },
  router: {
    advice: "Check the two names, and the two ports on your router.",
    title: "The web address doesn't lead here yet",
  },
  server: {
    advice: "Nothing was lost.",
    title: "Something went wrong on the server",
  },
};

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
  encryption: (at) => ({
    advice: "Turn on SMB 3 encryption there, or choose another place.",
    title: `${at} can't keep the connection private`,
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
  noFolder: (at: string, folder: string) =>
    `${at} has no folder named ${folder}. Make it there, or type another.`,
  noServer: "Nothing answered. Check the name or address.",
  password: "Enter the password.",
  server: "Enter its name or address.",
  several: "More than one device has this name. Enter its address.",
  username: "Enter the user name.",
} as const;

export const KIT_PROBLEM = {
  code: "That's the code of another kit.",
  groups: (wrong: readonly number[]) =>
    wrong.length > 2
      ? "The code has 8 groups of 4."
      : `Check group ${wrong.map((place) => place + 1).join(" and ")}.`,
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
  server: "The server couldn't do that. Try again.",
};

export const PASSWORD_HINT = {
  good: "Long enough",
  long: "At most 128 characters.",
  short: "At least 15 characters. A few unrelated words work well.",
} as const;

export const NAME_PROBLEM = {
  address: "A web address, such as app.yourchurch.org.",
  key: "Paste the key from Cloudflare.",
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
