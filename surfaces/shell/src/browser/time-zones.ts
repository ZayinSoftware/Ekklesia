/**
 * How Settings names and finds a time zone (ADR 0142). The server keeps an IANA name, such as
 * `America/Argentina/Buenos_Aires`; a person sees the place and what its time is called ("Buenos
 * Aires", "Argentina Standard Time"), and never the name itself. Everything comes from the browser's
 * own data, so there is no list here to keep up to date.
 */

/** One time zone as a person picks it. */
export interface TimeZoneChoice {
  /** The IANA name. */
  readonly id: string;
  /** The place, from the name's last part: "Port-au-Prince", "St. Johns". */
  readonly place: string;
  /** What the time there is called: "Mountain Time". Empty when the browser has no word for it. */
  readonly name: string;
  /** What a clock there shows now, in the reader's own style: "4:12 PM". */
  readonly time: string;
}

/** A place this browser can name, as the server accepts one: a region, then the place. Never an
 * offset (`UTC`, `Etc/GMT+7`), which is wrong for part of the year wherever clocks change. */
function isPlace(id: string): boolean {
  return id.includes("/") && !id.startsWith("Etc/");
}

/** The place, from the name's last part. */
export function placeOf(id: string): string {
  return id
    .slice(id.lastIndexOf("/") + 1)
    .replaceAll("_", " ")
    .replace(/^St /u, "St. ");
}

/** The time zone as a person picks it, or only its place when this browser doesn't know it (a server
 * with newer data can). */
export function describeTimeZone(id: string, now: Date, locale?: string): TimeZoneChoice {
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: id,
      timeZoneName: "longGeneric",
    }).formatToParts(now);
    const name = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
    const time = parts
      .filter((part) => part.type !== "timeZoneName")
      .map((part) => part.value)
      .join("")
      .trim();
    return { id, name, place: placeOf(id), time };
  } catch {
    return { id, name: "", place: placeOf(id), time: "" };
  }
}

/** This device's time zone, which is only ever suggested: whoever sets up the church may be
 * somewhere else. `undefined` when it isn't a place, as on a server or a locked-down browser. */
export function deviceTimeZone(): string | undefined {
  const id = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof id === "string" && isPlace(id) ? id : undefined;
}

/**
 * Every time zone to choose from, by place: the ones this browser knows, and `also` (the one that is
 * set, and the device's), which can carry another name for the same place.
 */
export function timeZoneChoices(
  also: readonly (string | null | undefined)[],
  now: Date,
  locale?: string,
): readonly TimeZoneChoice[] {
  const ids = new Set(Intl.supportedValuesOf("timeZone").filter(isPlace));
  for (const id of also) {
    if (typeof id === "string") {
      ids.add(id);
    }
  }
  return [...ids]
    .map((id) => describeTimeZone(id, now, locale))
    .sort((left, right) => left.place.localeCompare(right.place, locale));
}

/** Folded for matching: no accents, no case, and a space for every other separator. */
function folded(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The choices that hold every word typed, in the place, what its time is called, or its region:
 * "denver", "mountain", "sao paulo", "america indiana". */
export function matchingTimeZones(
  choices: readonly TimeZoneChoice[],
  typed: string,
): readonly TimeZoneChoice[] {
  const words = folded(typed).split(" ").filter(Boolean);
  return words.length === 0
    ? choices
    : choices.filter((choice) => {
        const held = ` ${folded(`${choice.id} ${choice.name}`)}`;
        return words.every((word) => held.includes(` ${word}`));
      });
}
