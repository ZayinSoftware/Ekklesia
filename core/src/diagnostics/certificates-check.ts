import type {
  CertificateAuthorityDamage,
  CertificateAuthorityRecord,
  CertificateRenewalFailure,
  CertificateRenewalFailureReason,
  CertificateRotationPhase,
  InstallationReportReading,
  InternalCertificateId,
  ServerCertificateDamage,
  ServerCertificateDueReason,
  ServerCertificateRecord,
} from "./installation-report.js";
import { installationReportProblemDetails } from "./storage-encryption-check.js";

/**
 * `pnpm doctor`'s `certificates.internal` (ADR 0112 §6, §8; slice S3b-1): the installation CA and the
 * server certificates it signs, **as the installer last read them**. Doctor runs in a container
 * without the installation's TLS directory, so it never reads a certificate itself: it reads the
 * installation report (`installation-report.ts`), says when that was, and counts the days left from
 * each certificate's own dates.
 *
 * ADR 0112's thresholds, with its *error* reported as a failure:
 *
 * - **The installation CA:** a warning from 12 months before its end, a failure from 3 months before
 *   it, or once it has ended. A warning while its key is kept off the server, since nothing can be
 *   renewed here then, and while a rotation is under way. A failure when it is damaged.
 * - **A server certificate:** a warning when less than a third of its lifetime is left or it is
 *   otherwise due for renewal; a failure under 7 days, once expired, or when it is damaged.
 * - **A renewal that failed:** a warning at once, not at a threshold (D5), until that certificate is
 *   renewed. So is a renewal not yet verified everywhere its certificate is served (`unverified`),
 *   until it is.
 * - **With `CERTIFICATES=private-ca`** (ADR 0112 §3a; slice S3b-4), the site CA by the same
 *   thresholds as the installation CA, and the site certificate it signs as a server certificate.
 *   Rotating the site CA means every device that trusts it trusting the new one, which its lines say.
 *
 * It reports; it stops nothing (ADR 0112 §6). A failure makes Doctor's result NOT READY, which is
 * what it is: an installation whose own TLS is about to fail, or has. No service is stopped, and no
 * expiry ever turns verification off.
 *
 * - **`skipped`** when no report is configured, as in a manual deployment or a development checkout.
 * - **`warning`, never a pass,** when a report is configured and can't be used, or holds no
 *   certificates.
 *
 * **Nothing from the host.** Certificates are named by their role. The report carries dates, states
 * and reasons from fixed lists, and nothing else is printed.
 */

export type CertificatesCheckId = "certificates.internal";
export const CERTIFICATES_CHECK_ID: CertificatesCheckId = "certificates.internal";

/** ADR 0112 §8: a warning from 12 months before the CA's end, an error from 3 months before it. */
export const CERTIFICATE_AUTHORITY_WARNING_DAYS = 365;
export const CERTIFICATE_AUTHORITY_FAILURE_DAYS = 90;
/** ADR 0112 §6: an error under 7 days. */
export const SERVER_CERTIFICATE_FAILURE_DAYS = 7;

export interface CertificatesCheck {
  readonly id: CertificatesCheckId;
  readonly status: "failure" | "pass" | "skipped" | "warning";
  readonly summary: string;
  readonly details: readonly string[];
}

type Severity = "pass" | "warning" | "failure";

const NAMES: Readonly<Record<InternalCertificateId, string>> = Object.freeze({
  postgres: "Database server certificate",
  "object-storage": "Object storage's certificate",
  routing: "Routing service's certificate",
  site: "Site certificate (what browsers are served, from the site CA)",
});

const AUTHORITY_DAMAGE: Readonly<Record<CertificateAuthorityDamage, string>> = Object.freeze({
  "missing-certificate": "its certificate is missing",
  "unreadable-certificate": "its certificate can't be read",
  "unreadable-key": "its key can't be read",
  "key-mismatch": "its key does not match its certificate",
});

const DUE: Readonly<Record<ServerCertificateDueReason, string>> = Object.freeze({
  "key-mismatch": "its key does not match it",
  untrusted: "the installation CA does not verify it",
  issuer: "it was issued by another CA",
  names: "its names are not the ones it must have",
  expired: "it has expired",
  "last-third": "less than a third of its lifetime is left",
  "beyond-authority": "it ends after the installation CA does",
});

const SERVER_DAMAGE: Readonly<Record<ServerCertificateDamage, string>> = Object.freeze({
  "missing-key": "its key is missing",
  "unreadable-key": "its key can't be read",
  "missing-certificate": "it is missing",
  "unreadable-certificate": "it can't be read",
});

const FAILURES: Readonly<Record<CertificateRenewalFailureReason, string>> = Object.freeze({
  refused: "the service did not accept the new certificate, so the one before it was put back",
  "authority-key": "the installation CA's key was not on the server to sign it",
  issue: "the new certificate could not be issued",
  unverified:
    "the new certificate is in place, but not yet verified everywhere it is served; the one before it is kept to put back",
});

const ROTATION: Readonly<Record<Exclude<CertificateRotationPhase, "none">, string>> = Object.freeze(
  {
    begun:
      "the new CA is trusted beside the old one, and the operator is yet to confirm that every verifier outside the installation trusts it too",
    confirmed:
      "verifiers outside the installation are confirmed, and the server certificates are yet to be reissued from the new CA",
    reissued:
      "the server certificates are reissued from the new CA, and the old CA is removed once the overlap has passed",
    finishing: "the old CA is being removed from what the installation trusts",
  },
);

const RECORDED_ONLY =
  "Doctor does not read the certificates itself. The installer reads them on every run, in ekklesia-install status, and in ekklesia-install maintenance certificates, which renews what is due.";

const DAY_MS = 86_400_000;

function date(value: string): string {
  return value.slice(0, 10);
}

/** Whole days from `now` to `end`, negative once it has passed. */
function daysLeft(end: string, now: Date): number {
  return Math.floor((Date.parse(end) - now.getTime()) / DAY_MS);
}

function worst(severities: readonly Severity[]): Severity {
  if (severities.includes("failure")) return "failure";
  if (severities.includes("warning")) return "warning";
  return "pass";
}

function plural(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

/** What a CA's lines say: the installation CA's, or the site CA's (private-ca). */
interface AuthorityWords {
  readonly title: string;
  readonly rotate: string;
  readonly damaged: string;
  readonly ended: string;
  readonly overlap: string;
  readonly issuedUpTo: string;
}

const INSTALLATION_AUTHORITY: AuthorityWords = Object.freeze({
  title: "Installation CA",
  rotate: "ekklesia-install ca-rotate",
  damaged: "",
  ended: "Every connection inside the installation that verifies it fails.",
  overlap: "verifiers outside the installation, such as an operator's proxy, trust the new one",
  issuedUpTo: "Server certificates are issued",
});

const SITE_AUTHORITY: AuthorityWords = Object.freeze({
  title: "Site CA",
  rotate: "ekklesia-install ca-rotate --site",
  damaged: " A new one would have to be trusted again by every device.",
  ended: "Every device that trusts it refuses the sites.",
  overlap: "every device that trusts it trusts the new one",
  issuedUpTo: "The site certificate is issued",
});

/** A CA's lines, and how serious they are. */
function authority(
  record: CertificateAuthorityRecord,
  now: Date,
  words: AuthorityWords = INSTALLATION_AUTHORITY,
): [Severity, string[]] {
  const lines: string[] = [];
  const severities: Severity[] = [];
  if (record.state === "damaged") {
    return [
      "failure",
      [
        `${words.title}: damaged, ${AUTHORITY_DAMAGE[record.reason]}. Nothing can be renewed until it is restored from a backup of the configuration directory; the installer on the host says what is affected.${words.damaged}`,
      ],
    ];
  }
  if (record.state === "keyless") {
    severities.push("warning");
    lines.push(
      `${words.title}: its key is not on this server, so no certificate can be renewed here. Put it back, then run ekklesia-install maintenance certificates, which renews what is due.`,
    );
  }
  if (record.notAfter !== undefined) {
    const days = daysLeft(record.notAfter, now);
    if (days < 0) {
      severities.push("failure");
      lines.push(
        `${words.title}: ended on ${date(record.notAfter)}. ${words.ended} Rotate it: ${words.rotate}.`,
      );
    } else if (days < CERTIFICATE_AUTHORITY_FAILURE_DAYS) {
      severities.push("failure");
      lines.push(
        `${words.title}: ends on ${date(record.notAfter)}, in ${plural(days)}, less than 3 months. Rotate it now: ${words.rotate}, which keeps the old CA trusted beside the new one until ${words.overlap}.`,
      );
    } else if (days < CERTIFICATE_AUTHORITY_WARNING_DAYS) {
      severities.push("warning");
      lines.push(
        `${words.title}: ends on ${date(record.notAfter)}, in ${plural(days)}, less than 12 months. ${words.issuedUpTo} only up to its end; plan its rotation (${words.rotate}).`,
      );
    } else {
      lines.push(`${words.title}: valid until ${date(record.notAfter)}, ${plural(days)} left.`);
    }
  }
  if (record.rotation !== "none") {
    severities.push("warning");
    lines.push(
      `${words === SITE_AUTHORITY ? "A rotation of the site CA" : "A CA rotation"} is under way: ${ROTATION[record.rotation]}. Continue it with ${words.rotate}.`,
    );
  }
  return [worst(severities), lines];
}

/** Why a certificate is due, in words, naming the site CA for the site certificate. */
function dueWords(id: InternalCertificateId, reason: ServerCertificateDueReason): string {
  if (id === "site" && reason === "untrusted") return "the site CA does not verify it";
  if (id === "site" && reason === "beyond-authority") return "it ends after the site CA does";
  return DUE[reason];
}

/** A server certificate's line, and how serious it is. */
function server(record: ServerCertificateRecord, now: Date): [Severity, string] {
  const name = NAMES[record.id];
  if (record.state === "damaged") {
    return [
      "failure",
      `${name}: damaged, ${SERVER_DAMAGE[record.reason]}. Run the installer on the host, which says how to restore it or have it reissued.`,
    ];
  }
  if (record.notAfter === undefined || record.notBefore === undefined) {
    // Only a due certificate can come without its dates.
    return [
      "warning",
      `${name}: due for renewal${record.state === "due" ? `, ${dueWords(record.id, record.reason)}` : ""}.`,
    ];
  }
  const days = daysLeft(record.notAfter, now);
  const lifetime = Date.parse(record.notAfter) - Date.parse(record.notBefore);
  const lastThird = Date.parse(record.notAfter) - now.getTime() < lifetime / 3;
  const reason = record.state === "due" ? record.reason : lastThird ? "last-third" : undefined;
  if (days < 0) {
    return [
      "failure",
      `${name}: expired on ${date(record.notAfter)}. Connections that verify it fail until it is renewed: ekklesia-install maintenance certificates.`,
    ];
  }
  if (days < SERVER_CERTIFICATE_FAILURE_DAYS) {
    return [
      "failure",
      `${name}: ends on ${date(record.notAfter)}, in ${plural(days)}, and is due for renewal${reason === undefined ? "" : `: ${dueWords(record.id, reason)}`}. Renew it: ekklesia-install maintenance certificates.`,
    ];
  }
  if (reason !== undefined) {
    return [
      "warning",
      `${name}: ends on ${date(record.notAfter)}, in ${plural(days)}, and is due for renewal: ${dueWords(record.id, reason)}. The installer renews it on its next run, or ekklesia-install maintenance certificates now.`,
    ];
  }
  return ["pass", `${name}: valid until ${date(record.notAfter)}, ${plural(days)} left.`];
}

function failure(record: CertificateRenewalFailure): string {
  const name = `${NAMES[record.id].charAt(0).toLowerCase()}${NAMES[record.id].slice(1)}`;
  if (record.reason === "unverified") {
    return `The renewal of the ${name}, at ${record.at}, is not finished: ${FAILURES[record.reason]}. The installer verifies it again on its next run, or ekklesia-install maintenance certificates now. This is reported until it is verified.`;
  }
  const why =
    record.id === "site" && record.reason === "authority-key"
      ? "the site CA's key was not on the server to sign it"
      : FAILURES[record.reason];
  return `The last renewal of the ${name} failed, at ${record.at}: ${why}. The certificate in use was kept. This is reported until a renewal succeeds.`;
}

function unusable(details: readonly string[]): CertificatesCheck {
  return Object.freeze({
    details: Object.freeze([...details, RECORDED_ONLY]),
    id: CERTIFICATES_CHECK_ID,
    status: "warning",
    summary: "Internal certificates: no usable recorded inspection",
  });
}

/** The check, from a reading of the installation report, with days counted from `now`. */
export function certificatesCheck(
  reading: InstallationReportReading,
  now: Date = new Date(),
): CertificatesCheck {
  if (reading.kind === "not-configured") {
    return Object.freeze({
      details: Object.freeze([
        "No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer records its certificates there; a manual deployment manages its own.",
      ]),
      id: CERTIFICATES_CHECK_ID,
      status: "skipped",
      summary: "Internal certificates not recorded",
    });
  }
  if (reading.kind === "unreadable") return unusable(installationReportProblemDetails(reading));
  const section = reading.report.certificates;
  if (section === undefined) {
    return unusable([
      "The installation report holds no record of the certificates. Run the installer again on the host.",
    ]);
  }

  const [authoritySeverity, authorityLines] = authority(section.authority, now);
  const [siteSeverity, siteLines] =
    section.siteAuthority === undefined
      ? (["pass", []] as [Severity, string[]])
      : authority(section.siteAuthority, now, SITE_AUTHORITY);
  const servers = section.servers.map((record) => server(record, now));
  const severities: Severity[] = [
    authoritySeverity,
    siteSeverity,
    ...servers.map(([severity]) => severity),
  ];
  if (section.renewalFailure !== undefined) severities.push("warning");
  const status = worst(severities);

  return Object.freeze({
    details: Object.freeze([
      `As the installer last read them, at ${section.inspectedAt}; days left are counted from now. ${RECORDED_ONLY}`,
      ...authorityLines,
      ...siteLines,
      ...servers.map(([, line]) => line),
      ...(section.renewalFailure === undefined ? [] : [failure(section.renewalFailure)]),
      ...(status === "pass"
        ? []
        : [
            "Nothing is stopped because a certificate is near its end, and no expiry ever turns TLS verification off.",
          ]),
    ]),
    id: CERTIFICATES_CHECK_ID,
    status,
    summary:
      status === "pass"
        ? "Internal certificates valid (last recorded inspection)"
        : status === "warning"
          ? "Internal certificates need attention (last recorded inspection)"
          : "Internal certificates need action now (last recorded inspection)",
  });
}

/** The check when reading the report failed in a way the reader did not foresee: never a pass. */
export function unreadableCertificatesCheck(): CertificatesCheck {
  return unusable([
    "The installation report could not be read.",
    "Nothing in it is shown or relied on.",
  ]);
}
