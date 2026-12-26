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
