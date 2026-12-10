import {
  BACKUP_PROTECTIONS,
  type BackupProtection,
  type BackupProtectionId,
  type BackupsSection,
  type InstallationReportReading,
} from "./installation-report.js";
import { installationReportProblemDetails } from "./storage-encryption-check.js";

/**
 * `pnpm doctor`'s `backup.storage` (ADR 0103 §3, slice S6a): the installation's backup destination,
 * **as the installer last recorded it**. Doctor runs in a container and cannot see the host's mounts,
 * so it reads the installation report (`installation-report.ts`) and says when the installer read
 * what it reports.
 *
 * It reports two kinds of thing, in ADR 0103 §3's terms:
 * - **Ekklesia's own transport**, which the installer *verified* from the live mount: SMB 3 with
 *   encryption required by the client. A share mounted without it is a **failure** (§4): the
 *   installer refuses to configure one, so finding one means something else is mounted there.
 * - **The operator's protections** of the storage behind it (§1's right column): each is
 *   *operator-confirmed*, *known absent* or *unverified*, from the operator's own records
 *   (`ekklesia-install confirm backup-storage`). Ekklesia never checks them, and says so. A known
 *   absent or unverified one is a **warning**, never a failure (§4).
 *
 * - **`pass`** when the transport is verified and every protection is operator-confirmed.
 * - **`warning`** when backups are not configured, the share was not mounted when last read, or a
 *   protection is known absent or unverified; and when a configured report can't be used, or was
 *   written before backups (slice S6).
 * - **`failure`** when the share was found mounted without encryption.
 * - **`skipped`** when no report is configured, as in a manual deployment.
 *
 * **Nothing from the host.** No share address, path, account or raw error is printed: only fixed
 * words, dates, and the operator's own words, which the report's reader has limited to one printable
 * line.
 */

export type BackupStorageCheckId = "backup.storage";
export const BACKUP_STORAGE_CHECK_ID: BackupStorageCheckId = "backup.storage";

export interface BackupStorageCheck {
  readonly id: BackupStorageCheckId;
  readonly status: "failure" | "pass" | "skipped" | "warning";
  readonly summary: string;
  readonly details: readonly string[];
}

const PROTECTION_NAMES: Readonly<Record<BackupProtectionId, string>> = Object.freeze({
  "storage-security":
    "External storage security (who and what can reach the storage, its administrator credential, its physical security)",
  "deletion-protection":
    "Deletion protection (the backups survive a deletion or rewrite made with anything the Ekklesia host holds)",
  redundancy: "Redundancy (one failed disk or device does not lose the backups)",
  "offsite-retention":
    "Offsite retention (a copy outside the building keeps earlier versions, so a deletion is not simply copied over)",
  capacity: "Capacity (room for the backups, with headroom for the storage's own protections)",
  monitoring:
    "Infrastructure monitoring (someone is told when the storage or its protections fail)",
});

const RECORDED_ONLY =
  "Doctor does not examine the host's mounts or the backup storage itself. Run the installer again on the host for a fresh reading of the mount.";

const OPERATORS =
  "The storage's protections are the operator's (ADR 0103 §1): Doctor reports the operator's records and never checks them. A protection known absent or unverified is a warning, never a failure. Record one with `ekklesia-install confirm backup-storage`.";

function protectionLine(protection: BackupProtection): string {
  const name = PROTECTION_NAMES[protection.id];
  const record = protection.record;
  switch (protection.state) {
    case "operator-confirmed":
      return record === undefined
        ? `${name}: operator-confirmed.`
        : `${name}: operator-confirmed by ${record.by}, recorded ${record.recordedAt}: "${record.note}". Ekklesia has not checked it.`;
    case "known-absent":
      return record === undefined
        ? `${name}: known absent.`
        : `${name}: known absent, recorded by ${record.by} ${record.recordedAt}: "${record.note}".`;
    case "unverified":
      return `${name}: unverified, nothing recorded.`;
  }
}

function check(
  status: BackupStorageCheck["status"],
  summary: string,
  details: readonly string[],
): BackupStorageCheck {
  return Object.freeze({
    details: Object.freeze([...details]),
    id: BACKUP_STORAGE_CHECK_ID,
    status,
    summary,
  });
}

function shareCheck(
  section: Extract<BackupsSection, { destination: "share" }>,
): BackupStorageCheck {
  const transport = section.transport;
  const gaps = section.protections.filter((entry) => entry.state !== "operator-confirmed").length;
  let transportLine: string;
  switch (transport?.state) {
    case "encrypted":
      transportLine = `Transport: verified, SMB 3 with encryption required by the client, as the installer read it from the live mount at ${transport.checkedAt}.`;
      break;
    case "not-encrypted":
      transportLine = `Transport: NOT ENCRYPTED. At ${transport.checkedAt}, what was mounted where the share belongs did not require SMB 3 encryption. Ekklesia's own transport must be encrypted (ADR 0103 §4), and the installer never mounts the share without it; nothing may be written there until the installer mounts the share again.`;
      break;
    case "not-mounted":
      transportLine = `Transport: the share was not mounted when the installer last read it, at ${transport.checkedAt}. Backups cannot reach it while it isn't.`;
      break;
    case undefined:
      transportLine = "Transport: the installer has not read the share's mount yet.";
      break;
  }
  const details = [
    `As the installer last recorded it. ${RECORDED_ONLY}`,
    transportLine,
    ...section.protections.map(protectionLine),
    OPERATORS,
  ];
  if (transport?.state === "not-encrypted") {
    return check("failure", "Backup share mounted without encryption", details);
  }
  if (transport?.state !== "encrypted") {
    return check(
      "warning",
      transport === undefined
        ? "Backup share: transport not read yet"
        : "Backup share not mounted (last recorded reading)",
      details,
    );
  }
  if (gaps > 0) {
    return check(
      "warning",
      `Backup storage: encrypted transport verified; ${gaps} of ${BACKUP_PROTECTIONS.length} operator protections known absent or unverified`,
      details,
    );
  }
  return check(
    "pass",
    "Backup storage: encrypted transport verified; every operator protection operator-confirmed",
    details,
  );
}

/** The check, from a reading of the installation report. */
export function backupStorageCheck(reading: InstallationReportReading): BackupStorageCheck {
  if (reading.kind === "not-configured") {
    return check("skipped", "Backup storage not recorded", [
      "No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer writes one with the backup destination it configured; a manual deployment has none.",
    ]);
  }
  if (reading.kind === "unreadable") {
    return check("warning", "Backup storage: no usable installation report", [
      ...installationReportProblemDetails(reading),
      RECORDED_ONLY,
    ]);
  }
  const section = reading.report.backups;
  if (section === undefined) {
    return check("warning", "Backup storage not reported", [
      "The installation report holds no backups section: an installer from before backups (slice S6) wrote it. Run the installer again on the host.",
    ]);
  }
  if (section.destination === "not-configured") {
    return check("warning", "Backups not configured", [
      "This installation has no backup destination, so nothing is backed up. Configure one by running the installer with BACKUP_SHARE (deploy/README.md, Backups).",
    ]);
  }
  return shareCheck(section);
}

/** The check when reading the report failed in a way the reader did not foresee: never a pass. */
export function unreadableBackupStorageCheck(): BackupStorageCheck {
  return check("warning", "Backup storage: no usable installation report", [
    "The installation report could not be read.",
    "Nothing in it is shown or relied on.",
  ]);
}
