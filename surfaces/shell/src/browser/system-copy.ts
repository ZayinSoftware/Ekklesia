import type { EkklesiaStatusTone } from "@ekklesia/ui";
import type { InstallationSystem, SystemModule } from "../installation-protocol.js";
import { calendarDate, lastSeenPhrase } from "./display-time.js";

/**
 * How Settings → System words what the server reports (ADR 0130). The server sends states and dates
 * only; every word is here, short (DESIGN.md §2.9), and none names an implementation term.
 */

export interface SystemFact {
  /** The badge: a tone and a word or two. */
  readonly badge: { readonly tone: EkklesiaStatusTone; readonly label: string };
  /** One short line beside it, or nothing. */
  readonly detail?: string;
  /** Someone has to look at it: the card then says where the reason is. */
  readonly attention?: true;
}

/** Shown when the server records something that needs looking at: where the reason is. */
export const SYSTEM_ATTENTION_HINT = "The server's status shows why.";

export function backupsFact(
  backups: InstallationSystem["backups"],
  now: Date,
  locale?: string,
): SystemFact {
  const last =
    backups.lastSuccessAt === undefined
      ? undefined
      : `Last backup ${lastSeenPhrase(new Date(backups.lastSuccessAt), now, locale)}`;
  const checked = backups.problem === "check";
  switch (backups.state) {
    case "not-set-up":
      return { badge: { label: "Not set up", tone: "warning" }, detail: "Not protected yet" };
    case "place-set":
      return {
        badge: { label: "Backup place set", tone: "warning" },
        detail: "Not protected yet. The first backup starts by itself.",
      };
    case "first-running":
      // A backup that was not restored once to check it protects nothing yet.
      return {
        badge: {
          label: last === undefined ? "First backup running" : "Backup not checked yet",
          tone: "warning",
        },
        detail: "Not protected yet",
      };
    case "backed-up":
      return { badge: { label: "Backed up", tone: "success" }, ...(last ? { detail: last } : {}) };
    case "failed":
      return {
        attention: true,
        badge: { label: checked ? "Backup check failed" : "Backup failed", tone: "warning" },
        detail: last ?? "No backup yet",
      };
    case "overdue":
      return {
        attention: true,
        badge: { label: checked ? "Backup check overdue" : "Backups overdue", tone: "warning" },
        detail: last ?? "No backup yet",
      };
    case "unreadable":
      return { attention: true, badge: { label: "Not known", tone: "warning" } };
    case "not-reported":
      return {
        badge: { label: "Not reported", tone: "neutral" },
        detail: "This server doesn't report backups.",
      };
  }
}

/** What is said and offered about "Back up now" (ADR 0167 §13). */
export interface BackupNowWords {
  /** The button's words. Without them there is no button: one waits, is under way, or can't be made here. */
  readonly press?: string;
  readonly words?: string;
  /** One was asked for and has not begun, or one is under way: the page looks again soon. */
  readonly moving?: "waiting" | "running";
}

/** A module change, an update or a check of a backup may keep it waiting, but none for this long as a rule. */
const LONG_WAIT_MS = 30 * 60_000;

export function backupNowWords(
  system: Pick<InstallationSystem, "backupNow" | "backups">,
  now: Date,
): BackupNowWords {
  const { backupNow, backups } = system;
  if (backups.runningSince !== undefined) {
    // The badge says it of the first one.
    return backups.state === "first-running" && backups.lastSuccessAt === undefined
      ? { moving: "running" }
      : { moving: "running", words: "Backup running" };
  }
  if (backupNow.waitingSince !== undefined) {
    const long = now.getTime() - Date.parse(backupNow.waitingSince) > LONG_WAIT_MS;
    return {
      moving: "waiting",
      words: long ? `Still waiting to start. ${SYSTEM_ATTENTION_HINT}` : "Waiting to start",
    };
  }
  if (
    !backupNow.offered ||
    backups.state === "not-set-up" ||
    backups.state === "not-reported" ||
    backups.state === "unreadable"
  ) {
    return {};
  }
  switch (backupNow.refused) {
    case "elsewhere":
      return { press: "Try again", words: "Not started. Another server has taken over." };
    case "unfinished":
      return {
        press: "Try again",
        words: `Not started. Something else isn't finished. ${SYSTEM_ATTENTION_HINT}`,
      };
    case "no-kit":
      return { press: "Try again", words: "Not started. Make a recovery kit first." };
    default:
      return {
        press:
          backups.state === "failed" && backups.problem === "backup" ? "Try again" : "Back up now",
      };
  }
}

/** The first backup, for as long as it is not done and checked: nothing is protected before that. */
export function firstBackup(backups: InstallationSystem["backups"]): string | undefined {
  switch (backups.state) {
    case "place-set":
      return "First backup starts by itself";
    case "first-running":
      return backups.lastSuccessAt === undefined
        ? "First backup running"
        : "First backup being checked";
    default:
      return undefined;
  }
}

/** What the Overview says while something is wrong with the backups, or nothing is known of them (ADR 0135 §9). */
export interface BackupsNotice {
  readonly title: string;
  readonly text: string;
  /** Whether there is a recovery kit already. */
  readonly kit: boolean;
}

export function backupsNotice(
  backups: InstallationSystem["backups"] | "unknown",
  now: Date,
  locale?: string,
): BackupsNotice | undefined {
  if (backups === "unknown") {
    return {
      kit: false,
      text: "The server didn't say how they are. This page keeps asking.",
      title: "Backups not known",
    };
  }
  if (backups.state === "not-set-up") {
    return {
      kit: false,
      text: "Nothing is backed up. If this server is lost, everything on it is lost.",
      title: "Not protected yet",
    };
  }
  const { attention, badge, detail } = backupsFact(backups, now, locale);
  if (backups.state === "not-reported") {
    return {
      kit: false,
      text: `${detail} Check them on the server itself.`,
      title: "Backups not reported",
    };
  }
  if (attention === undefined) {
    return undefined;
  }
  return backups.state === "unreadable"
    ? { kit: false, text: SYSTEM_ATTENTION_HINT, title: "Backups can't be checked" }
    : { kit: true, text: `${detail}.`, title: badge.label };
}

export function certificatesFact(
  certificates: InstallationSystem["certificates"],
  locale?: string,
): SystemFact {
  const until =
    certificates.validUntil === undefined
      ? undefined
      : `Valid until ${calendarDate(new Date(certificates.validUntil), locale)}`;
  switch (certificates.state) {
    case "ok":
      return { badge: { label: "Valid", tone: "success" }, ...(until ? { detail: until } : {}) };
    case "attention":
      return {
        attention: true,
        badge: { label: "Needs attention", tone: "warning" },
        ...(until ? { detail: until } : {}),
      };
    case "not-reported":
      return {
        badge: { label: "Not reported", tone: "neutral" },
        detail: "This server doesn't report certificates.",
      };
  }
}

export function moduleBadge(module: SystemModule): SystemFact["badge"] {
  switch (module.state) {
    case "running":
      return { label: "On", tone: "success" };
    case "disabled":
      return { label: "Off", tone: "neutral" };
    case "blocked":
      return { label: "Can't start", tone: "warning" };
  }
}

/** The Settings landing page's line for System: the version, and anything that needs attention. */
export function systemLandingLine(system: InstallationSystem): string {
  const attention = [
    ...(backupsFact(system.backups, new Date()).attention ? ["backups"] : []),
    ...(certificatesFact(system.certificates).attention ? ["certificates"] : []),
  ];
  const version = `Version ${system.version}`;
  return attention.length === 0
    ? version
    : `${version} · ${attention.join(" and ").replace(/^./u, (first) => first.toUpperCase())} need attention`;
}
