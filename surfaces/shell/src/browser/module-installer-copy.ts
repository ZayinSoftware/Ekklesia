import type { EkklesiaStatusTone } from "@ekklesia/ui";
import type {
  InstalledModule,
  ModuleAccess,
  ModuleInstaller,
  NamedModule,
} from "../module-installer-protocol.js";
import { calendarDate } from "./display-time.js";
import type { ShellIconName } from "./shell-icons.js";

/**
 * How Discover and Installed word what the server reports (ADR 0143 §9). The server sends fixed
 * states, module names and times only; every word is here, short (DESIGN.md §2.9), and none names an
 * implementation term.
 */

/** What an owner can do to a module here. */
export type ModuleActionKind = "install" | "remove" | "on" | "off";

/** "Countdown", "Countdown and Songs", "Countdown, Songs and Teams". */
function together(modules: readonly NamedModule[]): string {
  const names = modules.map(({ name }) => name);
  const last = names.at(-1) ?? "";
  return names.length < 2 ? last : `${names.slice(0, -1).join(", ")} and ${last}`;
}

const they = (modules: readonly NamedModule[], one: string, more: string): string =>
  modules.length === 1 ? one : more;

const ACCESS: Readonly<
  Record<
    Exclude<ModuleAccess["kind"], "module">,
    { readonly icon: ShellIconName; readonly text: string }
  >
> = Object.freeze({
  accounts: { icon: "accessAccounts", text: "Know when an account changes" },
  files: { icon: "accessFiles", text: "Store files" },
  names: { icon: "accessNames", text: "Read people’s names" },
  screens: { icon: "accessScreens", text: "Show on your screens" },
  "sign-up": { icon: "accessSignUp", text: "Add a step to signing up" },
});

/** What it can do, as the end of "It can …". A module it works with is drawn with that module's icon. */
export function accessLine(access: ModuleAccess): {
  readonly icon?: ShellIconName;
  readonly text: string;
} {
  return access.kind === "module" ? { text: `Work with ${access.name}` } : ACCESS[access.kind];
}

/** Why it can't be installed yet. */
export const NEEDS_SYSTEM_UPDATE = "Needs a system update";
export function needsModules(needs: readonly NamedModule[]): string {
  return `Needs ${together(needs)} first`;
}

/** What is said of an installed module that doesn't simply run. `installed` is every one there is. */
export function installedBadge(
  module: InstalledModule,
  installed: readonly InstalledModule[],
): { readonly label: string; readonly tone: EkklesiaStatusTone } | undefined {
  if (module.restartRequired) {
    return { label: module.on ? "On after a restart" : "Off after a restart", tone: "info" };
  }
  switch (module.state) {
    case "running":
      return undefined;
    case "disabled":
      return { label: "Off", tone: "neutral" };
    case "blocked": {
      const needs = installed.filter(
        ({ neededBy, state }) => state !== "running" && neededBy.some(({ id }) => id === module.id),
      );
      return {
        label: needs.length > 0 ? `Needs ${together(needs)}` : "Can’t start",
        tone: "warning",
      };
    }
  }
}

/** The question before each change, its button, and what a row or a card says meanwhile. */
export const ACTION_COPY: Readonly<
  Record<
    ModuleActionKind,
    {
      readonly ask: (name: string) => string;
      readonly button: string;
      readonly doing: string;
      readonly failed: (name: string) => string;
    }
  >
> = Object.freeze({
  install: {
    ask: (name) => `Install ${name}?`,
    button: "Install",
    doing: "Installing",
    failed: (name) => `${name} couldn’t be installed`,
  },
  off: {
    ask: (name) => `Turn off ${name}?`,
    button: "Turn off",
    doing: "Turning off",
    failed: (name) => `${name} couldn’t be turned off`,
  },
  on: {
    ask: (name) => `Turn on ${name}?`,
    button: "Turn on",
    doing: "Turning on",
    failed: (name) => `${name} couldn’t be turned on`,
  },
  remove: {
    ask: (name) => `Remove ${name}?`,
    button: "Remove",
    doing: "Removing",
    failed: (name) => `${name} couldn’t be removed`,
  },
});

export const REMOVE_KEEPS = "What you wrote is kept, and comes back if you install it again.";

/** The Dashboard's short absence, and what happens on the screens meanwhile. */
export function awayLine(action: ModuleActionKind, module: { readonly screens: boolean }): string {
  return (action === "remove" || action === "off") && module.screens
    ? "The Dashboard will be away for a moment. Screens stop showing it."
    : "The Dashboard will be away for a moment. Screens keep playing.";
}

export const AFTER_RESTART = "It takes effect when the server starts again.";

/** "Countdown needs it and stops too." */
export function stopsToo(neededBy: readonly NamedModule[]): string {
  return `${together(neededBy)} ${they(neededBy, "needs it and stops", "need it and stop")} too.`;
}

/** "Countdown needs it. Remove Countdown first." */
export function removeFirst(neededBy: readonly NamedModule[]): string {
  const names = together(neededBy);
  return neededBy.length === 1
    ? `${names} needs it. Remove ${names} first.`
    : `${names} need it. Remove them first.`;
}

export interface ChangeProgress {
  readonly label: string;
  /** How full the bar is, of 100. */
  readonly part: number;
}

/** Where a change stands. While the server is away it can't say, and it is then starting again. */
export function changeProgress(
  action: ModuleActionKind,
  step: string | null,
  away: boolean,
): ChangeProgress {
  const starting = action === "install" ? "Starting it" : "Starting again";
  if (away) {
    return { label: starting, part: 70 };
  }
  switch (step) {
    case "checking":
      return { label: action === "install" ? "Checking it" : "Getting ready", part: 25 };
    case "stopping":
    case "changing":
      return {
        label:
          action === "install"
            ? "Adding it"
            : action === "remove"
              ? "Taking it out"
              : "Starting again",
        part: 50,
      };
    case "starting":
      return { label: starting, part: 85 };
    case "undoing":
      return { label: "Putting everything back", part: 50 };
    default:
      return { label: "Getting ready", part: 8 };
  }
}

/** Said instead of the step when it takes a while. */
export const SLOW_LINE = Object.freeze({
  busy: "The server finishes something else first.",
  long: "This takes longer than usual.",
});

const NOTHING_CHANGED = "Nothing was changed.";

/** Why it wasn't done, and whether trying again can help. `unknown`: this page can't tell whether it was,
 * and must not say that it wasn't. */
export function failureCopy(
  action: ModuleActionKind,
  reason: string,
  blockedBy: NamedModule | null,
): { readonly text: string; readonly again: boolean; readonly unknown?: true } {
  switch (reason) {
    case "BUSY":
    case "MODULE_CHANGE_OPEN":
      return { again: true, text: "The server is busy with something else. Try again later." };
    case "OFFER_CHANGED":
      return { again: false, text: `It isn’t offered like that any more. ${NOTHING_CHANGED}` };
    case "ALREADY_INSTALLED":
      return { again: false, text: "It’s installed already." };
    case "NOT_INSTALLED":
    case "MODULE_NOT_INSTALLED":
      return { again: false, text: "It isn’t installed any more." };
    case "REQUIRED":
      return {
        again: false,
        text: blockedBy === null ? "Another module needs it." : removeFirst([blockedBy]),
      };
    case "NEEDS_MODULE":
      return {
        again: false,
        text:
          blockedBy === null
            ? `It needs another module first. ${NOTHING_CHANGED}`
            : `It needs ${blockedBy.name} first. ${NOTHING_CHANGED}`,
      };
    case "CHECK_FAILED":
      return { again: true, text: `It didn’t pass the safety check. ${NOTHING_CHANGED}` };
    case "NO_SPACE":
      return { again: true, text: `The server is too full. ${NOTHING_CHANGED}` };
    case "NOT_STARTED":
      return {
        again: true,
        text:
          action === "on"
            ? "It didn’t start, so it’s off again."
            : action === "install"
              ? "It didn’t start, so it was taken out again."
              : "The server didn’t start well without it, so it’s back as it was.",
      };
    case "NOT_UNDONE":
      return { again: false, text: "The server needs help. Ask the person who looks after it." };
    case "MODULE_INSTALLER_UNAVAILABLE":
      return { again: false, text: `This server isn’t set up for it. ${NOTHING_CHANGED}` };
    case "AUTHORIZATION_DENIED":
      return { again: false, text: "Only an owner can do this." };
    case "UNREACHABLE":
      return {
        again: true,
        text: "The server didn’t answer, so this page can’t tell whether it worked.",
        unknown: true,
      };
    case "LOST":
      return {
        again: false,
        text: "This page can’t tell how it went. Reload it to see.",
        unknown: true,
      };
    default:
      return { again: true, text: `Something went wrong. ${NOTHING_CHANGED}` };
  }
}

const DAY_MS = 24 * 60 * 60_000;

/** "3:10 AM", "yesterday", "Tuesday" or "Dec 1, 2026", whichever is the nearest that is clear. */
export function sinceWhen(then: Date, now: Date, locale?: string): string {
  const midnight = (date: Date): number =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(then)) / DAY_MS);
  if (days <= 0) {
    return new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(then);
  }
  if (days === 1) {
    return "yesterday";
  }
  return days < 7
    ? new Intl.DateTimeFormat(locale, { weekday: "long" }).format(then)
    : calendarDate(then, locale);
}

/** What Discover says of the search for modules, when it didn't go as it should. */
export function lookLine(
  { completeAt, lookedAt }: Pick<ModuleInstaller, "completeAt" | "lookedAt">,
  justFailed: boolean,
  now: Date,
  locale?: string,
): string | undefined {
  if (!justFailed && completeAt === lookedAt) {
    return undefined;
  }
  return completeAt === null
    ? "Couldn’t check for new modules"
    : `Couldn’t check for new modules since ${sinceWhen(new Date(completeAt), now, locale)}`;
}
