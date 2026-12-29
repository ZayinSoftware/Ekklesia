/** A moment the way a person says it, in this device's own time. */
const TIME = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "long" });
const DATE = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long" });
const DATE_AND_YEAR = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

const midnight = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

function dayOf(at: Date, now: Date): string {
  // Rounded, because a day on which the clocks change is an hour longer or shorter.
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (days === 0 || days === 1) {
    return days === 0 ? "today" : "yesterday";
  }
  return days > 1 && days < 7
    ? WEEKDAY.format(at)
    : (at.getFullYear() === now.getFullYear() ? DATE : DATE_AND_YEAR).format(at);
}

/** `today, 2:30 AM`, `Wednesday, 2:30 AM` or `December 18, 2:30 AM`. */
export const when = (moment: string, now = new Date()): string =>
  `${dayOf(new Date(moment), now)}, ${TIME.format(new Date(moment))}`;

/** `December 18, 2026`: a day that is read years later too. */
export const day = (moment: string): string => DATE_AND_YEAR.format(new Date(moment));

/** The same as `when`, at the start of a line. */
export const When = (moment: string, now = new Date()): string =>
  when(moment, now).replace(/^./, (first) => first.toUpperCase());
