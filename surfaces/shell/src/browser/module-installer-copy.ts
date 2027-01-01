import type { EkklesiaStatusTone } from "@ekklesia/ui";
import type { DiscoverView } from "../dashboard-routes.js";
import type {
  FoundModule,
  InstalledModule,
  LeftModule,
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

/** What an owner can do to a module here. `return`: installs the version that one which an update of the
 * system left behind has waited for, which is its update to whoever reads this. */
export type ModuleActionKind = "install" | "return" | "update" | "back" | "remove" | "on" | "off";

/** "Countdown", "Countdown and Songs", "Countdown, Songs and Teams". */
export function together(modules: readonly NamedModule[]): string {
  const names = modules.map(({ name }) => name);
  const last = names.at(-1) ?? "";
  return names.length < 2 ? last : `${names.slice(0, -1).join(", ")} and ${last}`;
}

const they = (modules: readonly NamedModule[], one: string, more: string): string =>
  modules.length === 1 ? one : more;

const ACCESS: Readonly<
  Record<
    Exclude<ModuleAccess["kind"], "module" | "service">,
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
export function accessLine(access: Exclude<ModuleAccess, { readonly kind: "service" }>): {
  readonly icon?: ShellIconName;
  readonly text: string;
} {
  return access.kind === "module" ? { text: `Work with ${access.name}` } : ACCESS[access.kind];
}

/** A service that it newly talks to, where there is one line for it. */
export function connectsTo(service: Extract<ModuleAccess, { readonly kind: "service" }>): string {
  return `Connect to ${service.name}: ${service.purpose}`;
}

/** Why it can't be installed yet. */
export function waitsFor(found: Exclude<FoundModule, { readonly state: "ready" }>): string {
  switch (found.state) {
    case "needs-platform":
      return "Needs a system update";
    case "needs-release":
      return "No version for this system yet";
    case "needs-module":
      return `Needs ${together(found.needs)} first`;
  }
}

export const UPDATE_READY = "Update ready";

/** How a module that an update of the system left behind stands. */
export function leftState({ found }: LeftModule): string {
  if (found?.state === "ready") {
    return UPDATE_READY;
  }
  return found === null || found.state === "needs-release"
    ? "Waiting for its own update"
    : waitsFor(found);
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

const UPDATE_COPY = Object.freeze({
  ask: (name: string) => `Update ${name}?`,
  busy: (name: string) => `Updating ${name}`,
  button: "Update",
  doing: "Updating",
  failed: (name: string) => `${name} couldn’t be updated`,
});

/** The question before each change, its button, and what a row or a card says meanwhile. */
export const ACTION_COPY: Readonly<
  Record<
    ModuleActionKind,
    {
      readonly ask: (name: string) => string;
      readonly button: string;
      readonly doing: string;
      /** The window's title meanwhile. */
      readonly busy: (name: string) => string;
      readonly failed: (name: string) => string;
    }
  >
> = Object.freeze({
  back: {
    ask: () => "Go back to the last version?",
    busy: (name) => `Taking ${name} back`,
    button: "Go back",
    doing: "Going back",
    failed: (name) => `${name} couldn’t go back`,
  },
  install: {
    ask: (name) => `Install ${name}?`,
    busy: (name) => `Installing ${name}`,
    button: "Install",
    doing: "Installing",
    failed: (name) => `${name} couldn’t be installed`,
  },
  off: {
    ask: (name) => `Turn off ${name}?`,
    busy: (name) => `Turning off ${name}`,
    button: "Turn off",
    doing: "Turning off",
    failed: (name) => `${name} couldn’t be turned off`,
  },
  on: {
    ask: (name) => `Turn on ${name}?`,
    busy: (name) => `Turning on ${name}`,
    button: "Turn on",
    doing: "Turning on",
    failed: (name) => `${name} couldn’t be turned on`,
  },
  remove: {
    ask: (name) => `Remove ${name}?`,
    busy: (name) => `Removing ${name}`,
    button: "Remove",
    doing: "Removing",
    failed: (name) => `${name} couldn’t be removed`,
  },
  return: UPDATE_COPY,
  update: UPDATE_COPY,
});

export const REMOVE_KEEPS = "What you wrote is kept, and comes back if you install it again.";

/** Said before installing a module that people could use when it was removed, and before going back gives
 * somebody what its update took. */
export const ACCESS_RETURNS: Readonly<Record<"all" | "part", string>> = Object.freeze({
  all: "Everyone who could use it before can use it again.",
  part: "Some people can’t do everything they could before.",
});
/** …before and after it. */
export const ACCESS_WAITS = "Some access waits for review.";

/** Who can use a module that was just installed, as the server has it now; nothing when it is given to
 * somebody and nothing waits, or when that couldn't be read. */
export function whoCanUse(module: InstalledModule | undefined): string | undefined {
  const lines = [
    ...(module?.accessGiven === false ? ["Only owners can use it so far."] : []),
    ...(module?.accessWaits === true ? [ACCESS_WAITS] : []),
  ];
  return lines.length === 0 ? undefined : lines.join(" ");
}

/** In a module's menu, where "Go back" alone could mean the page. */
export const GO_BACK = "Go back to last version";

/** "Calendar returns to the version you had until Tuesday. Nothing you entered is lost." */
export function goesBackTo(name: string, until: string, now: Date, locale?: string): string {
  const when = sinceWhen(new Date(until), now, locale);
  return `${name} returns to the version you had until ${when}. Nothing you entered is lost.`;
}

/** Said before an update that nobody can go back from. */
export const NO_WAY_BACK = "You can’t go back to the old version after this update.";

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

/** What puts a version of the module in place, which then starts. */
const PUTTING: Readonly<Partial<Record<ModuleActionKind, string>>> = Object.freeze({
  back: "Putting it back",
  install: "Adding it",
  return: "Updating it",
  update: "Updating it",
});

/** Where a change stands. While the server is away it can't say, and it is then starting again. */
export function changeProgress(
  action: ModuleActionKind,
  step: string | null,
  away: boolean,
): ChangeProgress {
  const starting = action in PUTTING ? "Starting it" : "Starting again";
  if (away) {
    return { label: starting, part: 70 };
  }
  switch (step) {
    case "checking":
      return {
        label: action in PUTTING ? "Checking it" : "Getting ready",
        part: 25,
      };
    case "stopping":
    case "changing":
      return {
        label: PUTTING[action] ?? (action === "remove" ? "Taking it out" : "Starting again"),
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

export const NEEDS_HELP = "Ask the person who looks after it.";
const NOTHING_CHANGED = "Nothing was changed.";

/** "Calendar’s", and "Announcements’". */
export const whose = (name: string): string => `${name}’${name.endsWith("s") ? "" : "s"}`;

/** What a module that didn't start left behind, by what was done to it. */
function notStarted(action: ModuleActionKind, name: string): string {
  switch (action) {
    case "install":
      return "It didn’t start, so it was taken out again.";
    case "return":
      return `It didn’t start, so ${name} is off again. Nothing was lost.`;
    case "update":
      return `${name} is back on the version you had. Nothing was lost.`;
    case "back":
      return `It didn’t start, so ${name} is still on the newer version. Nothing was lost.`;
    case "on":
      return "It didn’t start, so it’s off again.";
    default:
      return "The server didn’t start well without it, so it’s back as it was.";
  }
}

/** Why it wasn't done, and whether trying again can help. `title` where the usual one says less, or would
 * say that it wasn't done when this page can't tell. */
export function failureCopy(
  action: ModuleActionKind,
  reason: string,
  blockedBy: NamedModule | null,
  name: string,
): { readonly title?: string; readonly text: string; readonly again: boolean } {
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
    case "REQUIRED": {
      const other = blockedBy?.name ?? "Another module";
      return {
        again: false,
        text:
          action === "update" || action === "back"
            ? `${other} needs the version you have. ${NOTHING_CHANGED}`
            : blockedBy === null
              ? `${other} needs it.`
              : removeFirst([blockedBy]),
      };
    }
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
        text: notStarted(action, name),
        ...(action === "update" ? { title: `${whose(name)} update didn’t start` } : {}),
      };
    case "NOT_UNDONE":
      return { again: false, text: `The server needs help. ${NEEDS_HELP}` };
    case "MODULE_INSTALLER_UNAVAILABLE":
      return { again: false, text: `This server isn’t set up for it. ${NOTHING_CHANGED}` };
    case "AUTHORIZATION_DENIED":
      return { again: false, text: "Only an owner can do this." };
    case "UNREACHABLE":
      return {
        again: true,
        text: "The server didn’t answer, so this page can’t tell whether it worked.",
        title: ACTION_COPY[action].busy(name),
      };
    case "LOST":
      return {
        again: false,
        text: "This page can’t tell how it went. Reload it to see.",
        title: ACTION_COPY[action].busy(name),
      };
    default:
      return { again: true, text: `Something went wrong. ${NOTHING_CHANGED}` };
  }
}

const DAY_MS = 24 * 60 * 60_000;

/** How many midnights ago, where the reader is. */
export function daysAgo(then: Date, now: Date): number {
  const midnight = (date: Date): number =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.round((midnight(now) - midnight(then)) / DAY_MS);
}

export const timeOfDay = (date: Date, locale?: string): string =>
  new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(date);

/** "3:10 AM", "yesterday", "Tuesday" or "Dec 1, 2026", whichever is the nearest that is clear. */
export function sinceWhen(then: Date, now: Date, locale?: string): string {
  const days = daysAgo(then, now);
  if (days <= 0) {
    return timeOfDay(then, locale);
  }
  if (days === 1) {
    return "yesterday";
  }
  return days < 7
    ? new Intl.DateTimeFormat(locale, { weekday: "long" }).format(then)
    : calendarDate(then, locale);
}

/**
 * What a page says of the search for releases. Discover says something only when it didn't go as it
 * should; Installed always says when it was, since "nothing to update" means little without it.
 */
export function lookLine(
  view: DiscoverView,
  { completeAt, lookedAt }: Pick<ModuleInstaller, "completeAt" | "lookedAt">,
  justFailed: boolean,
  now: Date,
  locale?: string,
): string | undefined {
  const at = completeAt === null ? undefined : new Date(completeAt);
  if (justFailed || completeAt !== lookedAt) {
    const missed = `Couldn’t check for ${view === "browse" ? "new modules" : "updates"}`;
    return at === undefined ? missed : `${missed} since ${sinceWhen(at, now, locale)}`;
  }
  if (view === "browse" || at === undefined) {
    return undefined;
  }
  const days = daysAgo(at, now);
  return days > 1
    ? `Checked for updates on ${sinceWhen(at, now, locale)}`
    : `Checked for updates ${days === 1 ? "yesterday" : "today"} at ${timeOfDay(at, locale)}`;
}
