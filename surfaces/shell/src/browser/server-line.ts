import type { ServerNotice } from "../platform-update-protocol.js";
import type { ServerPresenceState } from "../server-presence.js";
import type { UnansweredState } from "../unanswered-changes.js";
import { aboutMinutes } from "./platform-update-copy.js";
import type { ShellIconName } from "./shell-icons.js";

/**
 * The one line at the foot of every page about the server (ADR 0143 §5, ADR 0152 §10): that it goes away soon, that
 * it is coming back, what became of a change that got no answer, and that there is a newer Dashboard. One at a time,
 * the most pressing first. Nothing on it ever reloads the page by itself.
 */
export interface ServerLine {
  readonly kind: "away" | "check" | "newer" | "saved" | "soon";
  readonly icon: ShellIconName;
  readonly title: string;
  readonly detail?: string;
}

export interface ServerLineFacts {
  readonly state: ServerPresenceState;
  /** Away for an update of the platform, and not for a change of its modules. */
  readonly updating: boolean;
  readonly changes: UnansweredState;
  /** In how many seconds from now it goes away, and for how long. */
  readonly away: ServerNotice["away"];
  readonly newer: boolean;
  /** The page says it itself when the update is, to an owner. */
  readonly plannedHere: boolean;
}

const NOT_SAVED = "Not saved yet. Keep this page open.";

/** Whole minutes, never fewer than there are. */
export const minutesUntil = (inSeconds: number): number => Math.ceil(inSeconds / 60);

function goesAway(inSeconds: number): string {
  const minutes = minutesUntil(inSeconds);
  return inSeconds < 15
    ? "The Dashboard goes away now"
    : `The Dashboard goes away in ${minutes === 1 ? "a minute" : `${minutes} minutes`}`;
}

export function serverLine(facts: ServerLineFacts): ServerLine | undefined {
  const { away, changes, state, updating } = facts;
  if (state !== "here") {
    return {
      icon: "busy",
      kind: "away",
      title:
        state === "late"
          ? "Can’t reach the server. Still trying."
          : updating
            ? "Back in a few minutes"
            : "Back in a moment",
      ...(changes === "unsaved" || changes === "trying" ? { detail: NOT_SAVED } : {}),
    };
  }
  if (away !== null && !facts.plannedHere) {
    return {
      icon: "goesAway",
      kind: "soon",
      title: goesAway(away.inSeconds),
      ...(away.seconds === null
        ? {}
        : { detail: aboutMinutes(away.seconds).replace(/^about/u, "For about") }),
    };
  }
  switch (changes) {
    case "unsaved":
      return {
        detail: "It may not be saved.",
        icon: "warning",
        kind: "check",
        title: "Check your last change",
      };
    case "saved":
      return { icon: "backAndSaved", kind: "saved", title: "Back, and saved" };
    case "trying":
      return undefined;
    default:
      return facts.newer
        ? { icon: "reload", kind: "newer", title: "There’s a new version" }
        : undefined;
  }
}

/** When a line about going away is read aloud again: not with every minute that passes. */
const SAID_AT = [1, 2, 5, 10];

/** Which reading of a line this is: the same for every line that isn't read aloud anew. */
export function readingOf(line: ServerLine | undefined, away: ServerNotice["away"]): string {
  if (line === undefined) {
    return "";
  }
  if (line.kind === "soon" && away !== null) {
    const minutes = minutesUntil(away.inSeconds);
    return `soon ${away.inSeconds < 15 ? 0 : (SAID_AT.find((at) => minutes <= at) ?? "more")}`;
  }
  return `${line.title} ${line.detail ?? ""}`;
}
