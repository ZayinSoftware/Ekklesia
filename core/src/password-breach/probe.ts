/**
 * Doctor's reachability probe for the breach check (ADR 0101 §7): one request for a fixed prefix,
 * which no password's hash chose, through the same client and with the same 2-second deadline as a
 * real check. It asks nothing about any password, and reports only whether a valid answer came back.
 */
import { PASSWORD_BREACH_CHECK_LIMITS } from "./checker.js";
import { httpsRangeTransport, type RangeTransport, readRangeAnswer } from "./client.js";
import type { PasswordBreachCheckSetting } from "./setting.js";

/** The fixed prefix: the first range, chosen by nothing derived from a password. */
export const PROBE_PREFIX = "00000";

export type PasswordBreachProbeResult =
  | "reachable"
  | "timeout"
  | "unavailable"
  | "invalid-response";

export async function probePasswordBreachCheck(
  setting: PasswordBreachCheckSetting & { readonly mode: "on" },
  transport: RangeTransport = httpsRangeTransport(),
): Promise<PasswordBreachProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    PASSWORD_BREACH_CHECK_LIMITS.deadlineMilliseconds,
  );
  try {
    const lookup = await transport(
      new URL(`${setting.rangeBase}/range/${PROBE_PREFIX}`),
      controller.signal,
    );
    if (lookup.kind === "failed") {
      return lookup.cause;
    }
    return readRangeAnswer(lookup.body, new Set()) === undefined ? "invalid-response" : "reachable";
  } catch {
    return controller.signal.aborted ? "timeout" : "unavailable";
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
