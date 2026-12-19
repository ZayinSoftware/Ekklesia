import { SERVER_CERTIFICATE_FAILURE_DAYS } from "./certificates-check.js";
import type {
  InstallationReportReading,
  ManagedProxySection,
  ManagedProxySite,
  PublicCertificateFailureReason,
  PublicCertificateProblem,
} from "./installation-report.js";

/**
 * `pnpm doctor`'s two checks of the managed proxy (`PROXY=caddy`; ADR 0112 §2, §6; slice S3b-2), **as
 * the installer last read it**. Doctor runs in a container that sees neither the routing service's
 * storage nor the host's listener, so it reads the installation report (`installation-report.ts`) and
 * says when that was. Every install run, `ekklesia-install status` and the hourly maintenance task write
 * it.
 *
 * `certificates.public`, each site's publicly trusted certificate, by its place in `PUBLIC_HOSTNAMES`
 * (with `CERTIFICATES=private-ca`, ADR 0112 §3a, the site certificate from the installation's own site
 * CA, the same certificate for every place, its chain judged against that CA alone):
 *
 * - **`pass`**: every certificate valid.
 * - **`warning`**: less than a third of a certificate's lifetime left (the routing service renews it);
 *   a renewal or an issuance that failed, at once and not at a threshold (§6), until one succeeds; and,
 *   before `publish`, anything that would be a failure once published: nothing is served yet, and
 *   `publish` checks every certificate itself and opens nothing without them.
 * - **`failure`**, once published: under 7 days left (in a lifetime under 45 days, its last 7/45, as
 *   the installer's check judges it), or expired; a certificate that does not hold (other names,
 *   another issuer, no chain to the public roots, not valid yet); or none answering through the
 *   listener. NOT READY is what it is: the sites' HTTPS is about to fail, or has. Nothing is stopped,
 *   and an expired certificate is still served, never plaintext (§6).
 *
 * `network.managed-proxy`, the listener: before `publish`, or published. Always a **warning** while
 * client addresses are unverified (§2): "client addresses unverified: audit attribution reduced", until
 * the attended check against this listener has passed. An installation reached by its address alone
 * (ADR 0125) is said to be a trial, first: {@link TRIAL_WORDS}. Nothing else about it is judged
 * differently.
 *
 * Both are **`skipped`** with no report, an unusable one (`storage.encryption` says why), or an
 * installation without the managed proxy.
 *
 * **Nothing from the host.** The report holds no host name or address; its states and reasons come
 * from fixed lists, and nothing else is printed.
 */

export type ManagedProxyCheckId = "certificates.public" | "network.managed-proxy";
export const PUBLIC_CERTIFICATES_CHECK_ID = "certificates.public" as const;
export const MANAGED_PROXY_CHECK_ID = "network.managed-proxy" as const;

export interface ManagedProxyCheck {
  readonly id: ManagedProxyCheckId;
  readonly status: "failure" | "pass" | "skipped" | "warning";
  readonly summary: string;
  readonly details: readonly string[];
}

type Severity = "pass" | "warning" | "failure";

const DAY_MS = 24 * 60 * 60 * 1000;

/** ADR 0125 §6: how every report names an installation reached by its address alone. */
export const TRIAL_WORDS =
  "Trial installation, reached by its address only: for trying Ekklesia, not for a church's real data.";

const RECORDED_ONLY =
  "Doctor cannot see the routing service's storage or the host's listener from inside its container: this is the installer's last reading, made by every install run, `status` and the hourly maintenance task.";

const PROBLEMS: Readonly<Record<PublicCertificateProblem, string>> = Object.freeze({
  missing: "none has been obtained yet",
  unreadable: "the one stored can't be read",
  names: "its names are not the site's",
  issuer: "it was issued by another CA than the configured one",
  chain: "it does not chain to the public roots",
  "not-yet-valid": "it is not valid yet",
  timeout: "the listener did not answer in time",
  handshake: "the listener's TLS handshake failed",
  refused: "the listener refused the connection",
  unchecked: "it could not be checked",
});

const FAILURES: Readonly<Record<PublicCertificateFailureReason, string>> = Object.freeze({
  connection: "the CA could not connect to this host on port 80",
  dns: "the CA could not resolve the name to this host",
  unauthorized: "the CA did not find the expected challenge answer",
  "rate-limited": "the CA's rate limit was reached",
  rejected: "the CA rejected the request",
  caa: "the name's CAA records do not allow this CA",
  "dns-provider": "the DNS provider refused the challenge's record, or could not be reached",
  "dns-zone": "the zone of the challenge's record could not be found in DNS",
  "dns-propagation": "the challenge's record did not reach the zone's DNS servers in time",
  "ca-unreachable": "the CA could not be reached from this host",
  other: "the CA's answer was not one of the known kinds",
});

function ordinal(position: number): string {
  return `Site ${position} of PUBLIC_HOSTNAMES`;
}

function days(ms: number): string {
  const count = Math.floor(ms / DAY_MS);
  return count === 1 ? "1 day" : `${count} days`;
}

/** Before `publish` nothing is served, so nothing is about to fail for a visitor: what would be a
 * failure is a warning, and `publish`, which checks every certificate itself and opens nothing without
 * them, is the gate. */
function siteResult(
  site: ManagedProxySite,
  position: number,
  phase: ManagedProxySection["phase"],
  now: number,
): { severity: Severity; line: string } {
  const result = siteReading(site, position, phase, now);
  return phase === "challenge-only" && result.severity === "failure"
    ? { severity: "warning", line: result.line }
    : result;
}

function siteReading(
  site: ManagedProxySite,
  position: number,
  phase: ManagedProxySection["phase"],
  now: number,
): { severity: Severity; line: string } {
  const name = ordinal(position);
  const failure =
    site.lastFailure === undefined
      ? ""
      : ` Its last attempt, at ${site.lastFailure.at}, failed: ${FAILURES[site.lastFailure.reason]}.`;
  const atLeastWarning = (severity: Severity): Severity =>
    site.lastFailure !== undefined && severity === "pass" ? "warning" : severity;
  if (site.state === "unavailable") {
    if (site.reason === "missing" && phase === "challenge-only") {
      return {
        severity: "warning",
        line: `${name}: ${PROBLEMS.missing}; \`publish\` waits for it.${failure}`,
      };
    }
    return { severity: "failure", line: `${name}: ${PROBLEMS[site.reason]}.${failure}` };
  }
  const left = Date.parse(site.notAfter) - now;
  switch (site.state) {
    case "expired":
      return {
        severity: "failure",
        line: `${name}: EXPIRED at ${site.notAfter}. It is still served, never replaced by plain HTTP, until a renewal succeeds.${failure}`,
      };
    case "error":
      return {
        severity: "failure",
        line: `${name}: under ${SERVER_CERTIFICATE_FAILURE_DAYS} days left (${left > 0 ? days(left) : "less than a day"}, until ${site.notAfter}).${failure}`,
      };
    case "warning":
      return {
        severity: "warning",
        line: `${name}: less than a third of its lifetime left (until ${site.notAfter}); the routing service renews it.${failure}`,
      };
    case "valid":
      return {
        severity: atLeastWarning("pass"),
        line: `${name}: valid until ${site.notAfter}.${failure}`,
      };
  }
}

function skipped(id: ManagedProxyCheckId, summary: string, detail: string): ManagedProxyCheck {
  return Object.freeze({ details: Object.freeze([detail]), id, status: "skipped", summary });
}

function section(
  id: ManagedProxyCheckId,
  reading: InstallationReportReading,
): ManagedProxySection | ManagedProxyCheck {
  const label = id === PUBLIC_CERTIFICATES_CHECK_ID ? "Public certificates" : "Managed proxy";
  if (reading.kind === "not-configured") {
    return skipped(
      id,
      `${label} not recorded`,
      "No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE).",
    );
  }
  if (reading.kind === "unreadable") {
    return skipped(
      id,
      `${label}: no usable installation report`,
      "The installation report could not be used (`storage.encryption` says why). Nothing in it is relied on.",
    );
  }
  const managed = reading.report.managedProxy;
  if (managed === undefined) {
    return skipped(
      id,
      id === PUBLIC_CERTIFICATES_CHECK_ID ? "No public certificates" : "No managed proxy",
      "This installation does not use the managed proxy (PROXY=caddy).",
    );
  }
  return managed;
}

function isCheck(value: ManagedProxySection | ManagedProxyCheck): value is ManagedProxyCheck {
  return "status" in value;
}

/** `certificates.public`, from a reading of the installation report, at `now` (ms since the epoch). */
export function publicCertificatesCheck(
  reading: InstallationReportReading,
  now: number,
): ManagedProxyCheck {
  const managed = section(PUBLIC_CERTIFICATES_CHECK_ID, reading);
  if (isCheck(managed)) return managed;
  const results = managed.sites.map((site, index) =>
    siteResult(site, index + 1, managed.phase, now),
  );
  const severity: Severity = results.some((result) => result.severity === "failure")
    ? "failure"
    : results.some((result) => result.severity === "warning")
      ? "warning"
      : "pass";
  const summary =
    severity === "pass"
      ? "Public certificates valid"
      : severity === "warning"
        ? "Public certificates need attention"
        : "Public certificates failing";
  return Object.freeze({
    details: Object.freeze([
      `As the installer last read them, at ${managed.inspectedAt}, ${managed.phase === "published" ? "through the listener" : "from the routing service's storage (before `publish`)"}. ${RECORDED_ONLY}`,
      ...results.map((result) => result.line),
      "`ekklesia-install status` names each site.",
    ]),
    id: PUBLIC_CERTIFICATES_CHECK_ID,
    status: severity,
    summary,
  });
}

/** `network.managed-proxy`, from a reading of the installation report. */
export function managedProxyCheck(reading: InstallationReportReading): ManagedProxyCheck {
  const managed = section(MANAGED_PROXY_CHECK_ID, reading);
  if (isCheck(managed)) return managed;
  const trial = managed.trial === true;
  const summary =
    managed.phase === "published"
      ? "Managed proxy published; client addresses unverified"
      : "Managed proxy closed until publish; client addresses unverified";
  return Object.freeze({
    details: Object.freeze([
      ...(trial ? [TRIAL_WORDS] : []),
      `As the installer last read it, at ${managed.inspectedAt}. ${RECORDED_ONLY}`,
      managed.phase === "published"
        ? trial
          ? "Published: the sites are open on LISTEN_ADDRESS, TCP ports 80 and 443, and object storage on its own port, STORAGE_PORT."
          : "Published: the sites are open on LISTEN_ADDRESS, TCP ports 80 and 443."
        : "Closed until `publish`: nothing answers on 443, and port 80 answers only certificate challenges (with DNS-01 or private-ca, nothing).",
      "Client addresses unverified: audit attribution reduced. The listener trusts no forwarding header, and rate limiting stays on (ADR 0112 §2). The attended check against this listener comes with a later part of the installer.",
    ]),
    id: MANAGED_PROXY_CHECK_ID,
    status: "warning",
    summary: trial ? `Trial installation. ${summary}` : summary,
  });
}

/** Both checks, as Doctor reports them when its installation report can't be opened at all. */
export function unreadableManagedProxyChecks(): readonly [ManagedProxyCheck, ManagedProxyCheck] {
  const reading: InstallationReportReading = { kind: "unreadable", problem: "unreadable" };
  return [publicCertificatesCheck(reading, 0), managedProxyCheck(reading)];
}
