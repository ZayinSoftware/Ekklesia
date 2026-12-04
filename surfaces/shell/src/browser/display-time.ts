/**
 * How Settings words a display's dates. Coarse on purpose: the server records when a display was last
 * in touch at most every few minutes (`DEVICE_LAST_SEEN_THROTTLE_MS`), so "within the last hour" is
 * the finest honest answer, and nothing here ever claims a screen is online right now.
 */

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** "within the last hour", "3 hours ago", "yesterday", "5 days ago", or the date for anything older
 * than a week. */
export function lastSeenPhrase(lastSeenAt: Date, now: Date, locale?: string): string {
  const elapsed = Math.max(0, now.getTime() - lastSeenAt.getTime());
  if (elapsed < HOUR_MS) {
    return "within the last hour";
  }
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (elapsed < DAY_MS) {
    return relative.format(-Math.floor(elapsed / HOUR_MS), "hour");
  }
  if (elapsed < 7 * DAY_MS) {
    return relative.format(-Math.floor(elapsed / DAY_MS), "day");
  }
  return `on ${calendarDate(lastSeenAt, locale)}`;
}

/** A plain calendar date, such as "1 Oct 2026" or "Oct 1, 2026", in the reader's own locale. */
export function calendarDate(date: Date, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
}
