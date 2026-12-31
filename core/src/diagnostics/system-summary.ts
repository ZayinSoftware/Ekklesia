import { type BackupStanding, backupStanding } from "./backup-state.js";
import { certificatesCheck } from "./certificates-check.js";
import type {
  CertificateAuthorityRecord,
  InstallationReport,
  InstallationReportReading,
} from "./installation-report.js";
import { publicCertificatesCheck } from "./managed-proxy-check.js";

/**
 * What Settings → System shows of the installation report (ADR 0130): how well backups protect the
 * installation (ADR 0135 §9), whether certificates are fine, and the one date that says so. It is
 * Doctor's own judgement: the state `backup.recent` names, and `certificates.internal` and
 * `certificates.public` reduced to a state. So the Dashboard and Doctor can never disagree about the
 * same report. Like Doctor, it reports the installer's record, never a measurement of the host.
 *
 * Only fixed states and dates leave here: no reason, run identifier, certificate role or word of
 * Doctor's, so the Dashboard owns every word it shows.
 */

/**
 * - `ok`: every certificate check that applies passes.
 * - `attention`: any warns or fails, including a report that can't be used.
 * - `not-reported`: there is no report, or it records no certificates.
 */
export type SystemCertificatesState = "ok" | "attention" | "not-reported";

export interface SystemCertificates {
  readonly state: SystemCertificatesState;
  /** The earliest end of any certificate the report records with dates, RFC 3339 in UTC: every
   * recorded certificate is valid until at least then. */
  readonly validUntil?: string;
}

export interface InstallationSystemSummary {
  readonly backups: BackupStanding;
  readonly certificates: SystemCertificates;
}

function authorityEnd(record: CertificateAuthorityRecord | undefined): string | undefined {
  return record !== undefined && "notAfter" in record ? record.notAfter : undefined;
}

/** Every recorded end date, internal and public. */
function certificateEnds(report: InstallationReport): string[] {
  const ends: (string | undefined)[] = [];
  if (report.certificates !== undefined) {
    ends.push(authorityEnd(report.certificates.authority));
    ends.push(authorityEnd(report.certificates.siteAuthority));
    for (const server of report.certificates.servers) {
      ends.push("notAfter" in server ? server.notAfter : undefined);
    }
  }
  for (const site of report.managedProxy?.sites ?? []) {
    ends.push("notAfter" in site ? site.notAfter : undefined);
  }
  return ends.filter((end): end is string => end !== undefined);
}

function earliest(ends: readonly string[]): string | undefined {
  let found: string | undefined;
  for (const end of ends) {
    if (found === undefined || Date.parse(end) < Date.parse(found)) found = end;
  }
  return found;
}

function certificates(reading: InstallationReportReading, now: Date): SystemCertificates {
  if (reading.kind === "not-configured") return Object.freeze({ state: "not-reported" });
  if (reading.kind === "unreadable") return Object.freeze({ state: "attention" });
  const { report } = reading;
  if (report.certificates === undefined && report.managedProxy === undefined) {
    return Object.freeze({ state: "not-reported" });
  }
  const statuses = [
    ...(report.certificates === undefined ? [] : [certificatesCheck(reading, now).status]),
    ...(report.managedProxy === undefined
      ? []
      : [publicCertificatesCheck(reading, now.getTime()).status]),
  ];
  const validUntil = earliest(certificateEnds(report));
  return Object.freeze({
    state: statuses.every((status) => status === "pass") ? "ok" : "attention",
    ...(validUntil === undefined ? {} : { validUntil }),
  });
}

/** Settings → System's view of a reading of the installation report, at `now`. */
export function installationSystemSummary(
  reading: InstallationReportReading,
  now: Date = new Date(),
): InstallationSystemSummary {
  return Object.freeze({
    backups: backupStanding(reading, now.getTime()),
    certificates: certificates(reading, now),
  });
}
