/**
 * When access ends, in the viewer's own time zone (DESIGN.md §10.5, ADR 0097 design §3.9, §3.11).
 *
 * Every calculation takes the time zone explicitly, so it is the viewer's, never the server's, and
 * tests can pin one with daylight-saving changes. The browser supplies it
 * (`Intl.DateTimeFormat().resolvedOptions().timeZone`). Nothing here decides whether an end is
 * allowed: that is the server's delegation rule (ADR 0091 §2), and a page only says what it sends.
 *
 * **The presets:**
 * - **No end:** `null`, the default.
 * - **In 24 hours:** exactly 24 hours from now.
 * - **In 7 days:** the same time of day, seven calendar days from now, in the viewer's time zone
 *   (so across a daylight-saving change it is still, say, 18:00).
 * - **Through Sunday:** the end of the coming Sunday, 23:59:59 in the viewer's time zone. On a
 *   Sunday, the end of that day.
 * - **On a date, at a time:** that wall-clock time in the viewer's time zone. A time a daylight-saving
 *   change skips is moved forward by the change; a time it repeats is the first of the two.
 */

export type ExpiryPreset = "none" | "24h" | "7d" | "sunday" | "custom";

export const EXPIRY_PRESETS: readonly ExpiryPreset[] = Object.freeze([
  "none",
  "24h",
  "7d",
  "sunday",
  "custom",
]);

export const EXPIRY_PRESET_LABEL: Readonly<Record<ExpiryPreset, string>> = Object.freeze({
  "24h": "In 24 hours",
  "7d": "In 7 days",
  custom: "On a date",
  none: "No end",
  sunday: "Through Sunday",
});

interface WallTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

interface ZonedParts extends WallTime {
  /** 0 is Sunday. */
  readonly weekday: number;
}

const WEEKDAYS: Readonly<Record<string, number>> = Object.freeze({
  Fri: 5,
  Mon: 1,
  Sat: 6,
  Sun: 0,
  Thu: 4,
  Tue: 2,
  Wed: 3,
});

const formatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      day: "numeric",
      hour: "numeric",
      hourCycle: "h23",
      minute: "numeric",
      month: "numeric",
      second: "numeric",
      timeZone,
      weekday: "short",
      year: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall-clock reading of `instant` in `timeZone`. */
export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const values: Record<string, string> = {};
  for (const part of partsFormatter(timeZone).formatToParts(instant)) {
    values[part.type] = part.value;
  }
  return {
    day: Number(values.day),
    hour: Number(values.hour) % 24,
    minute: Number(values.minute),
    month: Number(values.month),
    second: Number(values.second),
    weekday: WEEKDAYS[values.weekday ?? "Sun"] ?? 0,
    year: Number(values.year),
  };
}

/** How far `timeZone` is ahead of UTC at `instant`, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number {
  const parts = zonedParts(new Date(instant), timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant a wall-clock time names in `timeZone`. A skipped time (spring forward) is read with the
 * offset before the change, which lands it the change's length later; a repeated time (fall back) is
 * the earlier of the two.
 */
export function instantOf(wall: WallTime, timeZone: string): Date {
  const local = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  const before = offsetAt(local - 12 * 3_600_000, timeZone);
  const after = offsetAt(local + 12 * 3_600_000, timeZone);
  const candidates = [local - before, local - after].sort((a, b) => a - b);
  for (const candidate of candidates) {
    const back = zonedParts(new Date(candidate), timeZone);
    if (
      back.year === wall.year &&
      back.month === wall.month &&
      back.day === wall.day &&
      back.hour === wall.hour &&
      back.minute === wall.minute
    ) {
      return new Date(candidate);
    }
  }
  // A skipped time: the offset from before the change moves it forward by the change.
  return new Date(local - before);
}

/** `days` calendar days after a wall-clock date, at another time of day. */
function addDays(
  parts: WallTime,
  days: number,
  time: Pick<WallTime, "hour" | "minute" | "second">,
) {
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    day: shifted.getUTCDate(),
    hour: time.hour,
    minute: time.minute,
    month: shifted.getUTCMonth() + 1,
    second: time.second,
    year: shifted.getUTCFullYear(),
  };
}

/** The end of the coming Sunday (today, on a Sunday), 23:59:59 in `timeZone`. */
export function throughSunday(now: Date, timeZone: string): Date {
  const parts = zonedParts(now, timeZone);
  const days = (7 - parts.weekday) % 7;
  return instantOf(addDays(parts, days, { hour: 23, minute: 59, second: 59 }), timeZone);
}

/** The same time of day, seven calendar days from now, in `timeZone`. */
export function inSevenDays(now: Date, timeZone: string): Date {
  const parts = zonedParts(now, timeZone);
  return instantOf(addDays(parts, 7, parts), timeZone);
}

const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/u;
const TIME_INPUT = /^(\d{2}):(\d{2})$/u;

/** A date (`YYYY-MM-DD`) and time (`HH:MM`) from the page's inputs, in `timeZone`, or `undefined`
 * when either is not a real date or time. */
export function customEnd(date: string, time: string, timeZone: string): Date | undefined {
  const day = DATE_INPUT.exec(date);
  const clock = TIME_INPUT.exec(time);
  if (day === null || clock === null) {
    return undefined;
  }
  const wall = {
    day: Number(day[3]),
    hour: Number(clock[1]),
    minute: Number(clock[2]),
    month: Number(day[2]),
    second: 0,
    year: Number(day[1]),
  };
  const check = new Date(Date.UTC(wall.year, wall.month - 1, wall.day));
  if (
    wall.hour > 23 ||
    wall.minute > 59 ||
    check.getUTCFullYear() !== wall.year ||
    check.getUTCMonth() !== wall.month - 1 ||
    check.getUTCDate() !== wall.day
  ) {
    return undefined;
  }
  return instantOf(wall, timeZone);
}

/** What a preset ends at, now. `undefined` for an unusable custom date. Every end is sent to the
 * API as a whole second, as its canonical instant (`toISOString()`). */
export function presetEnd(
  preset: ExpiryPreset,
  now: Date,
  timeZone: string,
  custom: { readonly date: string; readonly time: string } = { date: "", time: "" },
): Date | null | undefined {
  const end = (() => {
    switch (preset) {
      case "none":
        return null;
      case "24h":
        return new Date(now.getTime() + 24 * 3_600_000);
      case "7d":
        return inSevenDays(now, timeZone);
      case "sunday":
        return throughSunday(now, timeZone);
      case "custom":
        return customEnd(custom.date, custom.time, timeZone);
    }
  })();
  return end === null || end === undefined
    ? end
    : new Date(Math.floor(end.getTime() / 1000) * 1000);
}

/** The custom inputs' values for an instant, in `timeZone`, to start the fields from. */
export function wallInputs(instant: Date, timeZone: string): { date: string; time: string } {
  const parts = zonedParts(instant, timeZone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
  };
}

/** "Sun 30 Nov, 23:59": an end, in the viewer's time zone and locale. */
export function endDateTime(instant: Date, timeZone: string, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "short",
    timeZone,
    weekday: "short",
  }).format(instant);
}

/** "30 Nov", or "30 Nov 2027" when not this year. */
export function endDate(instant: Date, now: Date, timeZone: string, locale?: string): string {
  const sameYear = zonedParts(instant, timeZone).year === zonedParts(now, timeZone).year;
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    timeZone,
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(instant);
}

/** "today at 18:00", "tomorrow at 09:30", or the date (§3.13: the time when it is today or
 * tomorrow). */
export function whenPhrase(instant: Date, now: Date, timeZone: string, locale?: string): string {
  const target = zonedParts(instant, timeZone);
  const today = zonedParts(now, timeZone);
  const tomorrow = zonedParts(new Date(now.getTime() + 24 * 3_600_000), timeZone);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    timeZone,
  }).format(instant);
  const same = (a: WallTime, b: WallTime) =>
    a.year === b.year && a.month === b.month && a.day === b.day;
  if (same(target, today)) {
    return `today at ${time}`;
  }
  if (same(target, tomorrow)) {
    return `tomorrow at ${time}`;
  }
  return endDate(instant, now, timeZone, locale);
}
