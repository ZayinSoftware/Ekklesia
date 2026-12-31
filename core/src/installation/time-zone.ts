/**
 * The church's time zone (ADR 0142): one IANA name, such as `America/Denver`, or nothing. It says
 * where the church is, so every module that works with dates agrees on what "Sunday at 9" means.
 *
 * **A place, never an offset.** A fixed offset (`+05:00`, `Etc/GMT+7`, `EST`) or `UTC` is wrong for
 * part of the year anywhere that changes its clocks, and reads like an answer all the same, so only
 * a named place is accepted: a region the IANA database uses for places, then the place itself.
 *
 * **Known to this server.** The name must be one this process can calculate with, because that is
 * what a module will do with it. A browser with newer time zone data can offer a place this server
 * doesn't know yet; that is refused here rather than failing later inside a module.
 *
 * The name is kept as it was chosen. One place can have two names (`Asia/Kolkata` and
 * `Asia/Calcutta`), and browsers differ in which one they give; both are the same zone everywhere.
 */

/** Longer than any IANA name; the database holds the same limit. */
export const INSTALLATION_TIME_ZONE_MAX_LENGTH = 64;

/** The IANA regions that hold places. `Etc` holds only offsets. */
const PLACE =
  /^(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)(?:\/[A-Z][A-Za-z_+-]*){1,2}$/u;

/** Whether this is a time zone the installation can be set to: a named place this server knows. */
export function isInstallationTimeZone(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > INSTALLATION_TIME_ZONE_MAX_LENGTH ||
    !PLACE.test(value)
  ) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
