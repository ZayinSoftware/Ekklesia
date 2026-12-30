/**
 * Tonight, for an update of the platform: 3 AM in the church's time zone (ADR 0152 §11), wherever this
 * browser is. The server is given the exact moment and keeps that, so nothing that changes later, a clock or
 * the time zone itself, moves it.
 */

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
export const TONIGHT_HOUR = 3;
/** People at work are told this long before (`SERVER_NOTICE_AHEAD_MS` in the API). A night that is nearer is over. */
const AHEAD_MS = 15 * 60_000;

/** What calendars and clocks there show at that moment, as if they were UTC's. */
function wallThere(at: number, timeZone: string): number {
  const shown = new Map(
    new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
      day: "numeric",
      hour: "numeric",
      hourCycle: "h23",
      minute: "numeric",
      month: "numeric",
      second: "numeric",
      timeZone,
      year: "numeric",
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)]),
  );
  const part = (type: Intl.DateTimeFormatPartTypes): number => shown.get(type) ?? 0;
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
}

/** The coming night's 3 AM there, or the one after it when that is less than fifteen minutes away. */
export function comingNight(now: Date, timeZone: string): Date {
  const earliest = now.getTime() + AHEAD_MS;
  const there = wallThere(earliest, timeZone);
  const today = there - (there % DAY_MS) + TONIGHT_HOUR * HOUR_MS;
  const wall = today < there ? today + DAY_MS : today;
  // How far ahead of UTC that place is then, which isn't always what it is now: clocks change at night.
  const guess = wall - (wallThere(wall, timeZone) - wall);
  return new Date(wall - (wallThere(guess, timeZone) - guess));
}

/** "3 AM", as a clock there shows it, without minutes when there are none. */
export function timeThere(at: Date, timeZone: string | undefined, locale?: string): string {
  const minutes =
    timeZone === undefined
      ? at.getMinutes()
      : new Date(wallThere(at.getTime(), timeZone)).getUTCMinutes();
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    ...(minutes === 0 ? {} : { minute: "2-digit" }),
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(at);
}

/** Whether a clock there shows another time then than this device's. */
export function clocksDiffer(at: Date, timeZone: string): boolean {
  const moment = Math.floor(at.getTime() / 1000) * 1000;
  return wallThere(moment, timeZone) !== moment - at.getTimezoneOffset() * 60_000;
}

/** Whether that is the night to come, there: not the one after a night that is only just too near. */
export function isTonight(at: Date, now: Date, timeZone: string | undefined): boolean {
  const ahead = at.getTime() - now.getTime();
  const hour =
    timeZone === undefined
      ? at.getHours()
      : new Date(wallThere(at.getTime(), timeZone)).getUTCHours();
  return ahead <= DAY_MS && hour < 6;
}
