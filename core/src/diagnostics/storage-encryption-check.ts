import {
  INSTALLATION_REPORT_MAX_BYTES,
  type InstallationReportProblem,
  type InstallationReportReading,
  type InstallationReportRule,
  LOCAL_STORAGE_ENCRYPTION_LOCATIONS,
  type StorageEncryptionDetail,
  type StorageEncryptionLocation,
  type StorageEncryptionLocationId,
  type StorageEncryptionSummary,
} from "./installation-report.js";

/**
 * `pnpm doctor`'s `storage.encryption` (ADR 0102 §16, slice S10b): whether each location that holds
 * the installation's data is on encrypted storage, **as the installer last recorded it**. Doctor runs
 * in a container, where the host's block devices are invisible, so it never inspects storage itself:
 * it reads the installation report (`installation-report.ts`) and says plainly that it is reporting
 * the last recorded inspection, and when that was.
 *
 * **It reports; it never requires (0102 §16).** Each location is shown in ADR 0103 §3's terms:
 * *detected* is verified, *independently verified* is operator-confirmed (an attestation that
 * Ekklesia has not checked), *cannot be confirmed* is unverified, and *not encrypted* is a finding of
 * its own.
 *
 * - **`pass`** only when every local location is confirmed, detected or independently verified.
 * - **`warning`** otherwise (decision D1): the gap is in the operator's infrastructure, so it is the
 *   operator's warning under 0103 §4. Never a failure, and never an installer requirement. The
 *   maintainer's own deployment gate (0102 C1) is checked from a fresh report at S11, not here.
 * - **`skipped`** when no report is configured, as in a manual deployment or a development checkout.
 * - **`warning`, never a pass,** when a report is configured and can't be used: missing, too large,
 *   malformed, a version this Doctor doesn't read, or with no storage-encryption inspection in it.
 *
 * **Nothing from the host.** Locations are named by their role. No path, device name, storage
 * identifier, or raw error is ever printed. The only free text is an operator's own record of who
 * verified a location and how, which the report's reader has already limited to one printable line.
 */

export type StorageEncryptionCheckId = "storage.encryption";
export const STORAGE_ENCRYPTION_CHECK_ID: StorageEncryptionCheckId = "storage.encryption";

export interface StorageEncryptionCheck {
  readonly id: StorageEncryptionCheckId;
  readonly status: "pass" | "skipped" | "warning";
  readonly summary: string;
  readonly details: readonly string[];
}

const LOCATION_NAMES: Readonly<Record<StorageEncryptionLocationId, string>> = Object.freeze({
  docker: "Docker's data root and the database and object-storage volumes",
  configuration: "Configuration directory",
  data: "Data directory",
  "audit-key": "Audit signing key's directory",
  swap: "Swap",
  "backup-share": "Backup share",
});

const DETAILS: Readonly<Record<StorageEncryptionDetail, string>> = Object.freeze({
  "dm-crypt": "dm-crypt",
  "zfs-native": "ZFS native encryption",
  "memory-only": "memory only",
  "swap-off": "swap is off",
  several: "more than one encryption layer",
  "no-encryption-layer": "a local disk with no encryption layer",
  "virtual-machine": "a disk inside a virtual machine",
  "virtual-disk": "a virtual disk",
  "network-filesystem": "a network file system",
  "network-block-device": "a network block device",
  unsupported: "storage the check does not judge",
  unreadable: "storage the check could not read",
  missing: "the location did not exist",
  "inside-container": "inspected from inside a container",
  "detection-failed": "the inspection did not complete",
  "not-local":
    "not on this host, so it is never confirmed from here; it holds only encrypted backups",
  "not-configured": "no backup share is configured",
});

const PROBLEMS: Readonly<Record<InstallationReportProblem, string>> = Object.freeze({
  "not-absolute": "EKKLESIA_INSTALLATION_REPORT_FILE is not an absolute path.",
  missing: "The installation report named by EKKLESIA_INSTALLATION_REPORT_FILE does not exist.",
  "not-a-file": "The installation report named by EKKLESIA_INSTALLATION_REPORT_FILE is not a file.",
  "too-large": `The installation report is larger than ${INSTALLATION_REPORT_MAX_BYTES / 1024} KiB, so it was not read.`,
  unreadable: "The installation report could not be read.",
  "not-json": "The installation report is not valid JSON.",
  "wrong-format": "The file is not an installation report.",
  "unsupported-version": "The installation report is in a version this Doctor does not read.",
  invalid: "The installation report does not follow its format.",
});

const RULES: Readonly<Record<InstallationReportRule, string>> = Object.freeze({
  structure: "Its structure is not the report's.",
  timestamp: "A date in it is not a valid time in UTC.",
  "location-unknown": "It names a location the check does not have.",
  "location-repeated": "It lists a location twice.",
  "location-missing": "It leaves out a location.",
  result: "A location's result contradicts what its inspection found.",
  confirmation:
    "An operator confirmation is not valid, or is not on an independently verified location, or is newer than the inspection.",
  summary: "Its summary is not the weakest of its locations' results.",
  backups: "Its backups section does not follow its format.",
  "remote-proxy":
    "Its remote proxy section contradicts itself: an open listener without a check that holds, or a check newer than its comparison.",
  certificates: "Its certificates section does not follow its format.",
  "managed-proxy": "Its managed proxy section does not follow its format.",
  updates: "Its updates section does not follow its format.",
});

/**
 * Why a configured installation report could not be used, in fixed sentences: no path, contents or
 * raw error. Every check that reads the report says the same.
 */
export function installationReportProblemDetails(
  reading: Extract<InstallationReportReading, { kind: "unreadable" }>,
): readonly string[] {
  return Object.freeze([
    PROBLEMS[reading.problem],
    ...(reading.rule === undefined ? [] : [RULES[reading.rule]]),
    "Nothing in it is shown or relied on.",
  ]);
}

const SUMMARIES: Readonly<Record<StorageEncryptionSummary, string>> = Object.freeze({
  confirmed: "confirmed",
  "cannot-be-confirmed": "cannot be confirmed",
  "not-encrypted": "not encrypted",
});

const RECORDED_ONLY =
  "Doctor does not examine the host's storage itself. Run the installer again on the host for a fresh inspection.";

/** One location, in ADR 0103 §3's terms. */
function line(location: StorageEncryptionLocation): string {
  const name = LOCATION_NAMES[location.id];
  const detail = DETAILS[location.detail];
  switch (location.result) {
    case "detected":
      return `${name}: verified, detected (${detail}).`;
    case "independently-verified": {
      const confirmation = location.confirmation;
      return confirmation === undefined
        ? `${name}: operator-confirmed.`
        : `${name}: operator-confirmed, independently verified by ${confirmation.by}, recorded ${confirmation.confirmedAt}, how: "${confirmation.how}". The host saw ${detail}. This is the operator's attestation; Ekklesia has not checked it.`;
    }
    case "not-encrypted":
      return `${name}: not encrypted (${detail}).`;
    case "cannot-be-confirmed":
      return location.id === "backup-share"
        ? `${name}: not counted (${detail}).`
        : `${name}: unverified, cannot be confirmed (${detail}).`;
  }
}

function unusable(details: readonly string[]): StorageEncryptionCheck {
  return Object.freeze({
    details: Object.freeze([...details, RECORDED_ONLY]),
    id: STORAGE_ENCRYPTION_CHECK_ID,
    status: "warning",
    summary: "Storage encryption: no usable recorded inspection",
  });
}

/** The check, from a reading of the installation report. */
export function storageEncryptionCheck(reading: InstallationReportReading): StorageEncryptionCheck {
  if (reading.kind === "not-configured") {
    return Object.freeze({
      details: Object.freeze([
        "No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer writes one when it inspects the host; a manual deployment has none.",
        "Doctor does not examine the host's storage itself.",
      ]),
      id: STORAGE_ENCRYPTION_CHECK_ID,
      status: "skipped",
      summary: "Storage encryption not recorded",
    });
  }
  if (reading.kind === "unreadable") {
    return unusable(installationReportProblemDetails(reading));
  }
  const section = reading.report.storageEncryption;
  if (section === undefined) {
    return unusable(["The installation report holds no storage-encryption inspection."]);
  }

  const local = section.locations.filter((entry) =>
    LOCAL_STORAGE_ENCRYPTION_LOCATIONS.includes(entry.id),
  );
  const unconfirmed = local.filter(
    (entry) => entry.result !== "detected" && entry.result !== "independently-verified",
  ).length;
  const confirmed = section.summary === "confirmed";
  return Object.freeze({
    details: Object.freeze([
      `As the installer last recorded it, at ${section.detectedAt}. ${RECORDED_ONLY}`,
      ...section.locations.map(line),
      `Summary, the weakest local result: ${SUMMARIES[section.summary]}.`,
      ...(confirmed
        ? []
        : [
            "A warning for the installation's operator, never a failure: storage encryption is reported here, not required. Encryption the host can't see, such as a hypervisor's or a self-encrypting drive's, can be recorded through the installer once verified.",
          ]),
    ]),
    id: STORAGE_ENCRYPTION_CHECK_ID,
    status: confirmed ? "pass" : "warning",
    summary: confirmed
      ? "Storage encryption confirmed at every local location (last recorded inspection)"
      : `Storage encryption: ${unconfirmed} of ${local.length} local ${local.length === 1 ? "location" : "locations"} not confirmed (last recorded inspection)`,
  });
}

/** The check when reading the report failed in a way the reader did not foresee: never a pass. */
export function unreadableStorageEncryptionCheck(): StorageEncryptionCheck {
  return unusable([PROBLEMS.unreadable, "Nothing in it is shown or relied on."]);
}
