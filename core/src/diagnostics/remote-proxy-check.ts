import type {
  InstallationReportReading,
  RemoteProxyHold,
  RemoteProxySection,
} from "./installation-report.js";

/**
 * `pnpm doctor`'s `network.remote-proxy` (ADR 0104 §13; ADR 0114 §3, the maintainer's decision V1):
 * the listener for reverse proxies on other machines, and whether the attended check of their client
 * addresses still holds, **as the installer last compared it**. Doctor runs in a container and cannot
 * see Docker, the host's addresses or the published port, so it never compares anything itself: it
 * reads the installation report (`installation-report.ts`), and says when the comparison was made.
 *
 * - **`pass`**: the attended check holds, and the listener is open.
 * - **`warning`**: Docker's version changed since the check (the listener stays open, and the check is
 *   recommended again, never counted as verified); the check is missing, invalidated or could not be
 *   compared (the listener is closed); or the listener is held closed (an unfinished revocation, a
 *   restore awaiting its review, a verification under way, an enforcement failure).
 * - **`skipped`**: no report, an unusable one (`storage.encryption` says why), or an installation
 *   without a proxy on another machine.
 *
 * Nothing from the host: no address, interface, version or certificate is in the report or printed.
 */

export type RemoteProxyCheckId = "network.remote-proxy";
export const REMOTE_PROXY_CHECK_ID: RemoteProxyCheckId = "network.remote-proxy";

export interface RemoteProxyCheck {
  readonly id: RemoteProxyCheckId;
  readonly status: "pass" | "skipped" | "warning";
  readonly summary: string;
  readonly details: readonly string[];
}

const RECORDED_ONLY =
  "Doctor cannot see Docker or the host's network from inside its container: this is the installer's last comparison, made by every install run, `status` and `proxy-client` command.";

const HOLDS: Readonly<Record<RemoteProxyHold, string>> = Object.freeze({
  revocation:
    "A revocation is unfinished: `ekklesia-install proxy-client revoke` or `reopen` finishes it.",
  restore:
    "The installation was restored: review its certificates, then run `ekklesia-install proxy-client confirm`.",
  verification: "An attended verification is under way, or was interrupted.",
  invalidated:
    "A change invalidated the attended check: run `ekklesia-install proxy-client verify-source` again.",
  enforcement:
    "An enforcement failure was detected: fix its cause, then run `ekklesia-install proxy-client reopen`.",
});

function skipped(summary: string, details: readonly string[]): RemoteProxyCheck {
  return Object.freeze({
    details: Object.freeze([...details]),
    id: REMOTE_PROXY_CHECK_ID,
    status: "skipped",
    summary,
  });
}

function result(
  status: "pass" | "warning",
  summary: string,
  section: RemoteProxySection,
  details: readonly string[],
): RemoteProxyCheck {
  return Object.freeze({
    details: Object.freeze([
      `As the installer last compared it, at ${section.checkedAt}. ${RECORDED_ONLY}`,
      ...(section.verifiedAt === null
        ? ["No attended check from another machine has been recorded."]
        : [`The attended check from another machine was recorded at ${section.verifiedAt}.`]),
      ...details,
      ...(section.hold === null ? [] : [HOLDS[section.hold]]),
    ]),
    id: REMOTE_PROXY_CHECK_ID,
    status,
    summary,
  });
}

/** The check, from a reading of the installation report. */
export function remoteProxyCheck(reading: InstallationReportReading): RemoteProxyCheck {
  if (reading.kind === "not-configured") {
    return skipped("Proxy on another machine not recorded", [
      "No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE).",
    ]);
  }
  if (reading.kind === "unreadable") {
    return skipped("Proxy on another machine: no usable installation report", [
      "The installation report could not be used (`storage.encryption` says why). Nothing in it is relied on.",
    ]);
  }
  const section = reading.report.remoteProxy;
  if (section === undefined) {
    return skipped("No proxy on another machine", [
      "This installation has no listener for reverse proxies on other machines (PROXY_LISTEN).",
    ]);
  }
  switch (section.verification) {
    case "verified":
      return section.listener === "open"
        ? result(
            "pass",
            "Proxy on another machine: listener open, client address verified",
            section,
            [],
          )
        : result("warning", "Proxy on another machine: listener closed", section, [
            "The client address is verified, but the listener is closed.",
          ]);
    case "revalidate":
      return result(
        "warning",
        "Proxy on another machine: Docker changed since the attended check",
        section,
        [
          `Docker's version changed after the attended check. The listener stays ${section.listener}; the check is due again, and the new version is not counted as verified until it passes: run \`ekklesia-install proxy-client verify-source\`.`,
        ],
      );
    case "invalidated":
      return result(
        "warning",
        "Proxy on another machine: client address no longer verified; listener closed",
        section,
        [
          "A networking or security change invalidated the attended check, so the listener is closed until `ekklesia-install proxy-client verify-source` passes again.",
        ],
      );
    case "unverified":
      return result(
        "warning",
        "Proxy on another machine: client address unverified; the listener stays closed",
        section,
        [
          "The listener opens only once the attended check from another machine has passed: run `ekklesia-install proxy-client verify-source`.",
        ],
      );
    case "unknown":
      return result(
        "warning",
        "Proxy on another machine: client address could not be compared; listener closed",
        section,
        [
          "The installer could not read the configuration the check depends on, which never counts as verified.",
        ],
      );
  }
}
