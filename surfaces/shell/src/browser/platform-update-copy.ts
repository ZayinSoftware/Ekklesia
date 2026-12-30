import type { EkklesiaStatusTone } from "@ekklesia/ui";
import type { PastPlatformUpdate, PlatformUpdateView } from "../platform-update-protocol.js";
import type { NamedModule } from "../protocol-values.js";
import { STAGE_WORDS, type WaitingNow } from "../waiting/state.js";
import { calendarDate } from "./display-time.js";
import { daysAgo, NEEDS_HELP, timeOfDay, together } from "./module-installer-copy.js";
import type { ShellIconName } from "./shell-icons.js";
import { placeOf } from "./time-zones.js";
import { clocksDiffer, isTonight, timeThere } from "./tonight.js";

/**
 * How Settings → System words an update of the platform (ADR 0152 §3, §13). The server sends states, fixed
 * reasons, versions and moments only; every word is here, short (DESIGN.md §2.9), and none names an
 * implementation term.
 */

const MINUTE_MS = 60_000;
/** Sooner than this, a plan is one for "now". */
const SOON_MS = 5 * MINUTE_MS;

/** "about 6 minutes", and never less than "about a minute". */
export function aboutMinutes(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes === 1 ? "about a minute" : `about ${minutes} minutes`;
}

export const awayFor = (seconds: number): string =>
  `The Dashboard will be away for ${aboutMinutes(seconds)}.`;

/** Who else is there, when it is now. */
export function othersLine(others: number): string {
  return others === 1
    ? "Someone else is using it. They get 2 minutes to finish."
    : `${others} others are using it. They get 2 minutes to finish.`;
}

/** `installed`: the version there is; none when the modules' versions go with it. */
export const noWayBackTo = (installed: string | undefined): string =>
  installed === undefined
    ? "You can’t go back to the old versions after this."
    : `You can’t go back to ${installed} after this update.`;

/** "Tonight at 3 AM", in the church's time, and with the place when it isn't the time here. */
export function nightLine(
  at: Date,
  now: Date,
  timeZone: string | undefined,
  locale?: string,
): string {
  const day = isTonight(at, now, timeZone)
    ? "Tonight"
    : new Intl.DateTimeFormat(locale, {
        weekday: "long",
        ...(timeZone === undefined ? {} : { timeZone }),
      }).format(at);
  const place =
    timeZone !== undefined && clocksDiffer(at, timeZone) ? ` in ${placeOf(timeZone)}` : "";
  return `${day} at ${timeThere(at, timeZone, locale)}${place}`;
}

/** "today at 3:06 AM", "yesterday at 7:41 PM" or "on Dec 12, 2026"; "just now" for the last few minutes. */
export function ago(then: Date, now: Date, locale?: string): string {
  if (now.getTime() - then.getTime() < SOON_MS) {
    return "just now";
  }
  const days = daysAgo(then, now);
  return days > 1
    ? `on ${calendarDate(then, locale)}`
    : `${days === 1 ? "yesterday" : "today"} at ${timeOfDay(then, locale)}`;
}

const doesNotWork = (modules: readonly NamedModule[]): string =>
  `${together(modules)} ${modules.length === 1 ? "doesn’t" : "don’t"} work with`;

/** Which modules have no version for it. */
export const notYet = (modules: readonly NamedModule[], version: string): string =>
  `${doesNotWork(modules)} ${version} yet.`;

/** Until when they are off. */
export const offUntil = (modules: readonly NamedModule[]): string =>
  modules.length === 1
    ? `${together(modules)} turns off until it has its own update.`
    : `${together(modules)} turn off until they have their own updates.`;

export const nothingLost = (modules: readonly NamedModule[]): string =>
  `Nothing in ${modules.length === 1 ? "it" : "them"} is lost.`;

/** Why it can't be updated to yet. */
function blockedLine({
  modules,
  reason,
}: PlatformUpdateView["blockedBy"][number]): Pick<UpdateCard, "text" | "action"> {
  switch (reason) {
    case "MODULE":
      return {
        action: CHECK_AGAIN,
        text:
          modules.length === 0
            ? "A module doesn’t work with it yet"
            : `${doesNotWork(modules)} it yet`,
      };
    case "NO_SPACE":
      return { action: CHECK_AGAIN, text: "The server needs more free space" };
    case "NO_BACKUPS":
      return { action: CHECK_AGAIN, text: "Set up backups first" };
    case "BACKUP":
      return {
        action: CHECK_AGAIN,
        text: "The last backup isn’t good, or its place doesn’t answer",
      };
    case "UNFINISHED":
      return { action: CHECK_AGAIN, text: "The server has something else to finish first" };
    case "ELSEWHERE":
      return { text: "Another server is in charge now" };
    case "NOT_WELL":
      return {
        action: CHECK_AGAIN,
        text: "The server needs attention first. Its status shows why.",
      };
    case "ATTENDED":
      return { text: "Someone has to be at the server for this one" };
    default:
      return { action: CHECK_AGAIN, text: "It couldn’t be made ready" };
  }
}

/** Why a planned one didn't begin. */
function missedBecause(reason: string | null): string {
  switch (reason) {
    case "OFF":
      return "The server was off.";
    case "BUSY":
      return "The server was busy with something else.";
    case "CHANGED":
      return "Something changed after you planned it.";
    case "MODULE":
      return "A module didn’t work with it any more.";
    case "NO_SPACE":
      return "The server was too full.";
    case "NO_BACKUPS":
    case "BACKUP":
      return "The last backup wasn’t good, or its place didn’t answer.";
    case "ELSEWHERE":
      return "Another server is in charge now.";
    case "NOT_WELL":
      return "The server needed attention first.";
    default:
      return "Something was in the way.";
  }
}

/** Why the old version came back. */
function undoneBecause(reason: string | null): string {
  switch (reason) {
    case "BACKUP":
      return "The backup before it didn’t work.";
    case "COPY":
      return "The server couldn’t keep a copy first.";
    case "MIGRATIONS":
      return "It couldn’t take over what’s saved.";
    case "NOT_STARTED":
      return "It didn’t start.";
    case "NOT_WELL":
      return "It didn’t run as it should.";
    case "TIME":
      return "It took too long.";
    case "STOPPED":
    case "INTERRUPTED":
      return "It was cut off.";
    default:
      return "Something went wrong.";
  }
}

export interface UpdateCard {
  readonly icon: ShellIconName;
  /** Something that didn't go as it should. */
  readonly attention?: true;
  readonly title: string;
  readonly text?: string;
  /** One button at most. */
  readonly action?: {
    readonly kind: "ask" | "cancel" | "look" | "warn";
    readonly label: string;
  };
}

const STUCK: UpdateCard = Object.freeze({
  attention: true,
  icon: "warning",
  text: `The last update didn’t work. ${NEEDS_HELP}`,
  title: "The server needs help",
});

const CHECK_AGAIN = Object.freeze({ kind: "look", label: "Check again" } as const);

/** Whether that was in the night that just ended, here. */
const lastNight = (at: Date, now: Date): boolean => at.getHours() < 6 && daysAgo(at, now) === 0;

/** What the page says of the newer version there is; nothing when there is none. */
export function updateCard(
  view: PlatformUpdateView,
  now: Date,
  options: {
    readonly timeZone: string | undefined;
    /** This page asked for it now, and the server went off to do it before it could say so. */
    readonly leaving?: boolean;
    /** What stands in the server's place says of it, while the server is away. */
    readonly meanwhile?: WaitingNow | undefined;
    readonly locale?: string;
  },
): UpdateCard | undefined {
  const { last, plan, running, version } = view;
  if (options.meanwhile !== undefined) {
    const { name, stage } = options.meanwhile;
    const text = stage === undefined ? {} : { text: STAGE_WORDS[stage] };
    const to = running?.version ?? plan?.version ?? version;
    switch (name) {
      case "stuck":
        return STUCK;
      case "undoing":
        // Its first step is called what the whole of it is.
        return {
          icon: "busy",
          ...(stage === "putting-back" ? {} : text),
          title: "Putting the old version back",
        };
      case "updating":
        return { icon: "busy", ...text, title: to === null ? "Updating" : `Updating to ${to}` };
      default:
        // How it ended is only said by the server itself.
        return { icon: "busy", title: "Back in a moment" };
    }
  }
  if (running !== null) {
    switch (running.step) {
      case "stuck":
        return STUCK;
      case "undoing":
        return { icon: "busy", title: "Putting the old version back" };
      case "finishing":
        return {
          icon: "busy",
          text: "The server finishes the last of it",
          title: `Version ${running.version} is installed`,
        };
      default:
        return { icon: "busy", title: `Updating to ${running.version}` };
    }
  }
  if (plan !== null) {
    const at = new Date(plan.at);
    const ahead = at.getTime() - now.getTime();
    const action = { kind: "cancel", label: "Cancel" } as const;
    const title = `Version ${plan.version}`;
    if (ahead > SOON_MS) {
      return {
        action,
        icon: "atNight",
        text: nightLine(at, now, options.timeZone, options.locale),
        title,
      };
    }
    const minutes = Math.ceil(ahead / MINUTE_MS);
    return {
      action,
      icon: "briefly",
      text:
        minutes > 0
          ? `In ${minutes === 1 ? "a minute" : `${minutes} minutes`}`
          : ahead > -MINUTE_MS
            ? "Starting"
            : "As soon as the server is free",
      title,
    };
  }
  if (view.state === "current" || version === null) {
    return undefined;
  }
  if (options.leaving === true) {
    return { icon: "busy", title: `Updating to ${version}` };
  }
  const ended = last?.version === version ? last : null;
  const { updates = [], without = [] } = view.offer ?? {};
  const ask = view.state !== "ready" ? "look" : without.length > 0 ? "warn" : "ask";
  if (ended?.result === "undone" && view.state !== "blocked") {
    return {
      ...(view.state === "preparing"
        ? {}
        : {
            action: { kind: ask, label: ask === "warn" ? "Update anyway" : "Try again" } as const,
          }),
      attention: true,
      icon: "warning",
      text: `${
        ended.modules.length > 0
          ? `${together(ended.modules)} didn’t work with ${version}. `
          : view.installed === null
            ? ""
            : `You’re on ${view.installed}. `
      }Everything saved is still there.`,
      title: `${lastNight(new Date(ended.at), now) ? "Last night’s update" : "The update"} didn’t work`,
    };
  }
  switch (view.state) {
    case "ready": {
      const missed =
        ended?.result === "missed"
          ? {
              text: `It didn’t run${lastNight(new Date(ended.at), now) ? " last night" : ""}. ${missedBecause(ended.reason)}`,
            }
          : {};
      return without.length > 0
        ? {
            action: { kind: "warn", label: "Update anyway" },
            icon: "update",
            text: `${doesNotWork(without)} it yet`,
            ...missed,
            title: `Version ${version} is available`,
          }
        : {
            action: { kind: "ask", label: updates.length > 0 ? "Update all" : "Update" },
            icon: "update",
            ...(updates.length > 0 ? { text: `With updates for ${together(updates)}` } : {}),
            ...missed,
            title: `Version ${version} is ready`,
          };
    }
    case "blocked":
      return {
        icon: "update",
        title: `Version ${version} is available`,
        ...blockedLine(view.blockedBy[0] ?? { modules: [], reason: "FAILED" }),
      };
    case "preparing":
      return { icon: "busy", text: "Getting it ready", title: `Version ${version} is available` };
    default:
      return { icon: "update", title: `Version ${version} is available` };
  }
}

/** When this version came, for the version's own card. */
export function updatedLine(
  view: PlatformUpdateView,
  now: Date,
  locale?: string,
): string | undefined {
  const latest = view.history.find(({ result }) => result === "installed");
  return latest !== undefined && latest.to === view.installed
    ? `Updated ${ago(new Date(latest.at), now, locale)}`
    : undefined;
}

export interface PastLine {
  readonly key: string;
  readonly version: string;
  readonly when: string;
  readonly badge: { readonly label: string; readonly tone: EkklesiaStatusTone };
  readonly text?: string;
}

/** "Today, 3:06 AM", "Dec 27, 3:04 AM", or with its year when that isn't this one. */
function moment(at: Date, now: Date, locale?: string): string {
  const days = daysAgo(at, now);
  const day =
    days === 0
      ? "Today"
      : days === 1
        ? "Yesterday"
        : new Intl.DateTimeFormat(locale, {
            day: "numeric",
            month: "short",
            ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
          }).format(at);
  return `${day}, ${timeOfDay(at, locale)}`;
}

function pastLine(past: PastPlatformUpdate, now: Date, locale?: string): Omit<PastLine, "key"> {
  const line = { version: past.to, when: moment(new Date(past.at), now, locale) };
  switch (past.result) {
    case "installed":
      return { ...line, badge: { label: "Installed", tone: "success" } };
    case "undone":
      return {
        ...line,
        badge: { label: "Didn’t work", tone: "warning" },
        text: `${undoneBecause(past.reason)} The old version came back.`,
      };
    case "missed":
      return {
        ...line,
        badge: { label: "Didn’t run", tone: "neutral" },
        text: missedBecause(past.reason),
      };
  }
}

/** Every update there was, the newest first, and the one that isn't over yet on top. */
export function pastLines(
  view: PlatformUpdateView,
  now: Date,
  locale?: string,
): readonly PastLine[] {
  const { running } = view;
  const open =
    running?.step === "finishing"
      ? ({ label: "Installed, not finished yet", tone: "info" } as const)
      : running?.step === "stuck"
        ? ({ label: "Needs help", tone: "warning" } as const)
        : undefined;
  return [
    ...(running === null || open === undefined
      ? []
      : [
          {
            badge: open,
            key: "running",
            version: running.version,
            when: moment(new Date(running.since), now, locale),
          },
        ]),
    ...view.history.map((past, index) => ({
      ...pastLine(past, now, locale),
      key: `${past.at} ${index}`,
    })),
  ];
}

export const OLD_PROXY =
  "One part in front of the Dashboard is still the old one. The next update replaces it.";

/** What went wrong with asking. Nothing began, except where the words say that it isn't known. */
export function askProblem(code: string): string {
  switch (code) {
    case "OFFER_CHANGED":
      return "There’s a newer one now. Look again.";
    case "TIME":
      return "That moment has passed. Choose again.";
    case "INSTALLATION_TIME_ZONE_INVALID":
      return "The server doesn’t know this place yet. Choose another with the same time.";
    case "TIME_ZONE_CHOSEN":
      return "Someone chose the church’s time zone meanwhile. Look again.";
    case "AUTHORIZATION_DENIED":
      return "Only an owner can do this.";
    case "NOT_PLANNED":
      return "It isn’t planned any more.";
    case "UPDATE_PLANNED":
    case "PLANNED":
      return "It’s planned already.";
    case "UPDATE_RUNNING":
    case "BUSY":
      return "The server is updating already.";
    case "UNREACHABLE":
    case "LOST":
      return "The server didn’t answer, so this page can’t tell whether it worked.";
    default:
      return "Something went wrong. Nothing was changed.";
  }
}

export const TOO_SOON = "Try again in an hour. The last try was only just undone.";
