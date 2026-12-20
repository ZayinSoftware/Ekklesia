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
  switch (backups.state) {
    case "ok":
      return { badge: { label: "Backed up", tone: "success" }, ...(last ? { detail: last } : {}) };
    case "attention":
      return {
        badge: { label: "Needs attention", tone: "warning" },
        detail: last ?? "No backup yet",
      };
    case "not-set-up":
      return { badge: { label: "Not set up", tone: "neutral" } };
    case "not-reported":
      return {
        badge: { label: "Not reported", tone: "neutral" },
        detail: "This server doesn't report backups.",
      };
  }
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
    ...(system.backups.state === "attention" ? ["backups"] : []),
    ...(system.certificates.state === "attention" ? ["certificates"] : []),
  ];
  const version = `Version ${system.version}`;
  return attention.length === 0
    ? version
    : `${version} · ${attention.join(" and ").replace(/^./u, (first) => first.toUpperCase())} need attention`;
}
