import { type DashboardDestination, parseDashboardPath } from "./dashboard-routes.js";

/** Long enough for any Dashboard address; short enough that nothing else hides in one. */
const MAXIMUM_LENGTH = 2048;
const PLACEHOLDER_ORIGIN = "https://dashboard.invalid";

/**
 * Reads a "return to where I came from" value into a Dashboard destination, or refuses it
 * (ADR 0059).
 *
 * A return target is input: it arrives from a link another page or module built, so it is treated
 * as hostile until proven otherwise. ADR 0034 requires any return location to be a separately
 * validated, same-origin route decision. This is that validation, and it is deliberately narrow:
 *
 * - a string of at most 2 KiB, beginning with exactly one `/`;
 * - no whitespace or control character, no backslash, no percent-encoded slash, backslash, or dot,
 *   and no dot-segment — nothing a browser would normalize into a different address;
 * - no query and no fragment, for now;
 * - and it must be a page the Dashboard actually has (`parseDashboardPath` is neither `not-found`
 *   nor an Account link that opens nothing). An Account's own segment is read raw, by the same
 *   rules as the address bar's (ADR 0100 §8): plain, or `~/<encoded>`.
 *
 * The answer is a destination, never the raw string, so the caller can only ever navigate to the
 * canonical spelling of a real page. How a link carries a return target is the module navigation
 * contract's decision (ADR 0057); whatever carries it hands the value here first.
 */
export function parseReturnTarget(value: unknown): DashboardDestination | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > MAXIMUM_LENGTH) {
    return undefined;
  }
  if (!value.startsWith("/") || value.startsWith("//")) {
    return undefined;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
  if (/[\s\u0000-\u001f\u007f\\]/u.test(value) || /%(?:2f|5c|2e)/iu.test(value)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value, PLACEHOLDER_ORIGIN);
  } catch {
    return undefined;
  }
  if (
    url.origin !== PLACEHOLDER_ORIGIN ||
    url.search !== "" ||
    url.hash !== "" ||
    value.includes("?") ||
    value.includes("#") ||
    url.pathname !== value
  ) {
    return undefined;
  }
  const route = parseDashboardPath(url.pathname);
  // An Account link that opens nothing (ADR 0100 §8) is no place to come back to.
  return route.kind === "not-found" || route.kind === "account-link" ? undefined : route;
}
