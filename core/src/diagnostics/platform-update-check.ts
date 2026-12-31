import type { InstallationReportReading } from "./installation-report.js";

/**
 * `pnpm doctor`'s check of what an update of the platform left (ADR 0152 §7), **as the installer last read it**: an
 * update makes a copy of the database and the configuration beside them, to go back to by itself, and removes it
 * once the update stays or is undone. A copy that is still here with no update under way holds everything
 * that was in the database then, so it is said until it is gone. And when the new version's own proxy didn't answer,
 * the one before it goes on, without what the new one was made to put right (ADR 0152 §4).
 *
 * **Never a failure**: an update is started and decided by what Doctor finds, and none of these keeps the
 * platform from running.
 */
export const PLATFORM_UPDATE_CHECK_ID = "platform.update" as const;
export type PlatformUpdateCheckId = typeof PLATFORM_UPDATE_CHECK_ID;

export interface PlatformUpdateCheck {
  readonly id: PlatformUpdateCheckId;
  readonly status: "pass" | "skipped" | "warning";
  readonly summary: string;
  readonly details: readonly string[];
}

function check(
  status: PlatformUpdateCheck["status"],
  summary: string,
  details: readonly string[] = [],
): PlatformUpdateCheck {
  return Object.freeze({
    id: PLATFORM_UPDATE_CHECK_ID,
    status,
    summary,
    details: Object.freeze([...details]),
  });
}

export function unreadablePlatformUpdateCheck(): PlatformUpdateCheck {
  return check("skipped", "Updates not reported");
}

export function platformUpdateCheck(reading: InstallationReportReading): PlatformUpdateCheck {
  if (reading.kind !== "read") {
    return unreadablePlatformUpdateCheck();
  }
  const { updates } = reading.report;
  if (updates?.stuck === true) {
    return check("warning", "An update could not be undone", [
      "The update didn't work, and the version before could not be brought back by itself. This server goes on trying.",
      "`ekklesia-install status` on the server says what is in the way.",
    ]);
  }
  if (updates?.copyLeft === true) {
    return check("warning", "A copy of the database is left from an update", [
      "It holds everything that was in the database then, and no update needs it any more.",
      "`ekklesia-install status` on the server names it.",
    ]);
  }
  if (updates?.oldProxy === true) {
    return check("warning", "The proxy is still the one from before an update", [
      "The new version's proxy didn't answer as it should, so the one before it was put back. The next update tries again.",
      "Running the installer again on the server tries at once.",
    ]);
  }
  return check("pass", "Nothing is left of an update");
}
