import type { SetupProblem } from "@ekklesia/setup-link";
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
    advice: "Nothing was lost.",
    title: "The backup place isn't ready",
  },
  checks: {
    advice: "Nothing was changed.",
    title: "This server isn't ready yet",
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
  server: {
    advice: "Nothing was lost.",
    title: "Something went wrong on the server",
  },
};

/** Why a request was not taken. */
export const REFUSED: Readonly<Partial<Record<SetupProblem, string>>> &
  Readonly<{ server: string }> = {
  busy: "The server is still busy. Try again in a moment.",
  server: "The server couldn't do that. Try again.",
};

export const PASSWORD_HINT = {
  good: "Long enough",
  long: "At most 128 characters.",
  short: "At least 15 characters. A few unrelated words work well.",
} as const;

export const NAME_PROBLEM = {
  taken: "Another device already uses this name.",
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
