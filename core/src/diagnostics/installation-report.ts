import { constants } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import {
  PLATFORM_UPDATE_REASONS,
  PLATFORM_UPDATE_UNDONE_REASONS,
  type PlatformUpdateReason,
  type PlatformUpdateUndoneReason,
} from "../platform-update/platform-update.js";

/**
 * The installation report (ADR 0102 §3, §16; slice S10b): the small, versioned, credential-free copy
 * of what the installer knows that Doctor may read. The installer writes it on the host, atomically,
 * beside its root-only installation record, and mounts it read-only into the container Doctor runs
 * in and into the API, whose Settings → System shows the platform owner states and dates derived from
 * it (ADR 0130). `EKKLESIA_INSTALLATION_REPORT_FILE` names it. A manual deployment has none, and
 * every check that reads it is then skipped.
 *
 * **One format.** Each part of the installation the installer reports on is one optional section of
 * this report, validated here: `storageEncryption` (S10), `backups` (S6, ADR 0103 §3),
 * `remoteProxy` (S3a part 2c), `certificates` (S3b, ADR 0112 §8), `managedProxy` (S3b-2, ADR 0112
 * §2 and §6) and `updates` (ADR 0152 §7, §13) now, and recovery (S7) later.
 * A new section is added to this file, never as a second report.
 *
 * **Strict.** The report is read whole or not at all: a wrong format or version, anything larger
 * than {@link INSTALLATION_REPORT_MAX_BYTES}, an unknown key, a missing or repeated location, a
 * result that contradicts its own detail, or a summary that is not the one its locations give, and
 * the report is unreadable. A check that reads an unreadable report never passes.
 *
 * **Nothing sensitive.** It names locations by their role, results and details from fixed lists,
 * and an operator's confirmation in the operator's own words. It holds no path, device name, storage
 * identifier, address or credential, so nothing Doctor prints from it can carry one.
 *
 * **It is a record, not a measurement.** Its dates are when the installer inspected the host and when
 * an operator confirmed something. Doctor reports it as the last recorded inspection and never as an
 * examination of the host it runs on, which it cannot see from inside a container.
 */

export const INSTALLATION_REPORT_FORMAT = "ekklesia-installation-report";
export const INSTALLATION_REPORT_VERSION = 1;
/** Far more than any report needs; anything larger is refused unread. */
export const INSTALLATION_REPORT_MAX_BYTES = 64 * 1024;

/** The locations ADR 0102 §16 names, by role, in the order Doctor lists them. */
export const STORAGE_ENCRYPTION_LOCATIONS = Object.freeze([
  "docker",
  "configuration",
  "data",
  "audit-key",
  "swap",
  "backup-share",
] as const);
export type StorageEncryptionLocationId = (typeof STORAGE_ENCRYPTION_LOCATIONS)[number];

/** The locations on this host, whose weakest result is the summary (and 0102 C1's gate). The backup
 * share is not one: it is never confirmed from this host, and holds only restic's ciphertext. */
export const LOCAL_STORAGE_ENCRYPTION_LOCATIONS: readonly StorageEncryptionLocationId[] =
  Object.freeze(STORAGE_ENCRYPTION_LOCATIONS.filter((id) => id !== "backup-share"));

/**
 * ADR 0102 §16's results. *Detected* and *independently verified* are the two ways a location is
 * confirmed: the host sees an encryption layer, or the operator verified encryption the host can't
 * see and recorded how and by whom.
 */
export type StorageEncryptionResult =
  | "detected"
  | "independently-verified"
  | "not-encrypted"
  | "cannot-be-confirmed";

/** The weakest local result, with *detected* and *independently verified* both counting as
 * confirmed. */
export type StorageEncryptionSummary = "confirmed" | "not-encrypted" | "cannot-be-confirmed";

/** How the host saw a location's encryption (`deploy/scripts/storage-encryption.sh`). */
const DETECTED_DETAILS = ["dm-crypt", "zfs-native", "memory-only", "swap-off", "several"] as const;
/** Why the host saw none, on a local disk outside any virtual machine. */
const NOT_ENCRYPTED_DETAILS = ["no-encryption-layer"] as const;
/** Why the host judged a location but could not confirm it: encryption may lie where it can't see. */
const UNCONFIRMED_DETAILS = [
  "virtual-machine",
  "virtual-disk",
  "network-filesystem",
  "network-block-device",
  "unsupported",
] as const;
/** Why the host could not judge a location at all. Nothing can be confirmed over these. */
const FAILED_DETAILS = ["unreadable", "missing", "inside-container", "detection-failed"] as const;
/** The backup share's own: it is never inspected from this host. */
const NOT_LOCAL_DETAILS = ["not-local", "not-configured"] as const;

export type StorageEncryptionDetail =
  | (typeof DETECTED_DETAILS)[number]
  | (typeof NOT_ENCRYPTED_DETAILS)[number]
  | (typeof UNCONFIRMED_DETAILS)[number]
  | (typeof FAILED_DETAILS)[number]
  | (typeof NOT_LOCAL_DETAILS)[number];

/** An operator's record that they verified encryption outside this host: an attestation, which
 * Ekklesia has not checked (ADR 0103 §3). */
export interface StorageEncryptionConfirmation {
  /** Who verified it, in the operator's words. */
  readonly by: string;
  /** How it was verified, in the operator's words. */
  readonly how: string;
  /** When it was recorded, RFC 3339 in UTC. Never later than the inspection it was checked against. */
  readonly confirmedAt: string;
}

export interface StorageEncryptionLocation {
  readonly id: StorageEncryptionLocationId;
  readonly result: StorageEncryptionResult;
  /** What the inspection found, whatever the result: an independently verified location keeps the
   * reason the host could not confirm it. */
  readonly detail: StorageEncryptionDetail;
  /** Present exactly when the result is `independently-verified`. */
  readonly confirmation?: StorageEncryptionConfirmation | undefined;
}

export interface StorageEncryptionSection {
  /** When the installer last inspected the host, RFC 3339 in UTC. Separate from any confirmation's
   * own date. */
  readonly detectedAt: string;
  /** Every location, each exactly once, in {@link STORAGE_ENCRYPTION_LOCATIONS}' order. */
  readonly locations: readonly StorageEncryptionLocation[];
  /** Recomputed from the locations, never taken from the file. */
  readonly summary: StorageEncryptionSummary;
}

/**
 * The operator's protections of the backup storage (ADR 0103 §1's right column), in the report's
 * order. Ekklesia never checks one: each is operator-confirmed, known absent or unverified (§3).
 */
export const BACKUP_PROTECTIONS = Object.freeze([
  "storage-security",
  "deletion-protection",
  "redundancy",
  "offsite-retention",
  "capacity",
  "monitoring",
] as const);
export type BackupProtectionId = (typeof BACKUP_PROTECTIONS)[number];

/** ADR 0103 §3's states for what only the operator can establish: never `verified`. */
export type BackupProtectionState = "operator-confirmed" | "known-absent" | "unverified";

/** The operator's own record of a protection: who, when, and a note (ADR 0103 §3). */
export interface BackupProtectionRecord {
  readonly recordedAt: string;
  readonly by: string;
  readonly note: string;
}

export interface BackupProtection {
  readonly id: BackupProtectionId;
  readonly state: BackupProtectionState;
  /** Present exactly when the operator recorded one: operator-confirmed or known absent. */
  readonly record?: BackupProtectionRecord | undefined;
}

/**
 * Ekklesia's own transport to the share, as the installer last read it from the live mount: SMB 3
 * with encryption required by the client, or not, or not mounted.
 */
export type BackupTransportState = "encrypted" | "not-encrypted" | "not-mounted";

export interface BackupTransport {
  readonly state: BackupTransportState;
  /** When the installer read the live mount, RFC 3339 in UTC. */
  readonly checkedAt: string;
}

/** A run's identifier, as the installer makes it: when it started, in UTC, and 8 random hex digits. */
const BACKUP_RUN_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/u;
/** BACKUP_CHECK as the installer records it: a day of the week and a 24-hour local time. */
const BACKUP_CHECK_SCHEDULE_PATTERN = /^(mon|tue|wed|thu|fri|sat|sun) ([01]\d|2[0-3]):[0-5]\d$/u;

/** BACKUP_WARN_HOURS' range (decision B4's default is 26): more than a night, at most a week. */
export const BACKUP_WARN_HOURS_MIN = 25;
export const BACKUP_WARN_HOURS_MAX = 168;

/** A backup run, scheduled or on demand, as the installer recorded its end. */
export interface BackupRun {
  readonly run: string;
  /** `succeeded` only for a run that completed and was read back and checked. */
  readonly result: "succeeded" | "failed";
  readonly completedAt: string;
}

/** The last run that succeeded and was checked. */
export interface BackupSuccess {
  readonly run: string;
  readonly completedAt: string;
}

/** A weekly restore check (ADR 0102 §11; slice S6c): the newest complete run's dump restored into
 * a disposable PostgreSQL, with an empty migration plan against it. */
export interface BackupCheck {
  readonly check: string;
  readonly result: "passed" | "failed";
  readonly completedAt: string;
  /** The run it checked; absent when it failed before it found one. */
  readonly run?: string | undefined;
}

export interface BackupCheckPass {
  readonly check: string;
  readonly completedAt: string;
  readonly run: string;
}

/**
 * The backup runs (ADR 0102 §11; decision B4; slice S6b), as the installer last recorded them. Only
 * identifiers, fixed words and times: a failed run's reason stays on the host, where it may name a
 * path.
 */
export interface BackupRuns {
  /** BACKUP_WARN_HOURS: how old the last successful backup may be before Doctor warns. */
  readonly warnAfterHours: number;
  /** Since when the first backup of all is due; only until it has started (ADR 0167 §13). */
  readonly firstDueAt?: string | undefined;
  /** When the first backup of all started; only until a run has ended (ADR 0135 §9). */
  readonly firstStartedAt?: string | undefined;
  /** When the run that is under way now started, the first or any other; only while there is one. */
  readonly startedAt?: string | undefined;
  /** Absent before the first run. */
  readonly last?: BackupRun | undefined;
  /** Absent before the first successful run; carried forward through runs that fail after it. */
  readonly lastSuccess?: BackupSuccess | undefined;
  /** The last run found an earlier run's staging, left by a run that was stopped, and removed it. */
  readonly stagingLeft: boolean;
  /**
   * The weekly restore check's BACKUP_CHECK, `<day> <HH:MM>` in the host's local time; absent when
   * none is scheduled (a schedule written before the check).
   */
  readonly checkSchedule?: string | undefined;
  /** When the check was scheduled, or given another time; only with {@link checkSchedule}. */
  readonly checkScheduledAt?: string | undefined;
  /** The last weekly restore check; absent before the first. */
  readonly lastCheck?: BackupCheck | undefined;
  /** The last that passed; carried forward through checks that fail after it. */
  readonly lastCheckPass?: BackupCheckPass | undefined;
}

/**
 * The off-host anchors (ADR 0102 §14; slice S7), as the installer's uploader last recorded them: the
 * audit worker's checkpoint file, copied to the anchors repository on the backup share. Times,
 * results and a sequence number only; why a copy failed stays on the host.
 */
export interface BackupAnchors {
  /** The uploader's last attempt: a copy made, or one due that failed. */
  readonly lastAttempt: { readonly result: "succeeded" | "failed"; readonly at: string };
  /** The last copy made; absent before the first, carried forward through failures after it. */
  readonly lastCopy?:
    | {
        readonly at: string;
        /** The newest checkpoint's sequence number in that copy; absent for a file with none. */
        readonly through?: string | undefined;
      }
    | undefined;
}

export type BackupsSection =
  | { readonly destination: "not-configured" }
  | {
      readonly destination: "share";
      /** Absent until the installer has read the mount. */
      readonly transport?: BackupTransport | undefined;
      /** Absent until the installer has set up the nightly schedule. */
      readonly runs?: BackupRuns | undefined;
      /** Absent until the anchors uploader has first tried a copy. */
      readonly anchors?: BackupAnchors | undefined;
      /** Every protection, each exactly once, in {@link BACKUP_PROTECTIONS}' order. */
      readonly protections: readonly BackupProtection[];
    };

export const BACKUP_NOTE_MAX_LENGTH = 500;

/**
 * The installation's own server certificates (ADR 0112 §8), each signed by its installation CA: the
 * database's, object storage's, and, with an operator's proxy, the routing service's. With
 * `CERTIFICATES=private-ca` (ADR 0112 §3a; slice S3b-4), the site certificate too, which the site CA
 * signs and §8's renewal keeps. In the order Doctor lists them.
 */
export const INTERNAL_CERTIFICATES = Object.freeze([
  "postgres",
  "object-storage",
  "routing",
  "site",
] as const);
export type InternalCertificateId = (typeof INTERNAL_CERTIFICATES)[number];
/** The two every installation has; the routing service's exists only with an operator's proxy. */
const REQUIRED_INTERNAL_CERTIFICATES: readonly InternalCertificateId[] = [
  "postgres",
  "object-storage",
];

/** Why the installation CA can't sign (`deploy/scripts/server-certificate.sh authority`). */
export const CERTIFICATE_AUTHORITY_DAMAGE = Object.freeze([
  "missing-certificate",
  "unreadable-certificate",
  "unreadable-key",
  "key-mismatch",
] as const);
/** Why a server certificate is due for renewal now (`server-certificate.sh check`). */
export const SERVER_CERTIFICATE_DUE_REASONS = Object.freeze([
  "key-mismatch",
  "untrusted",
  "issuer",
  "names",
  "expired",
  "last-third",
  "beyond-authority",
] as const);
/** Why a server certificate can't be read at all, which renewal alone never repairs. */
export const SERVER_CERTIFICATE_DAMAGE = Object.freeze([
  "missing-key",
  "unreadable-key",
  "missing-certificate",
  "unreadable-certificate",
] as const);
/** Why the last renewal failed: the service refused the new pair (which was rolled back), the CA's
 * key was not there to sign with, or the new pair could not be issued. Or why it is not done yet:
 * `unverified`, the new pair in place and its service restarted, but not yet verified everywhere it is
 * served; the previous pair is kept to put back, and every run verifies it again. */
export const CERTIFICATE_RENEWAL_FAILURES = Object.freeze([
  "refused",
  "authority-key",
  "issue",
  "unverified",
] as const);
/** `ekklesia-install ca-rotate`'s phases (ADR 0112 §8), `none` when no rotation is under way. */
export const CERTIFICATE_ROTATION_PHASES = Object.freeze([
  "none",
  "begun",
  "confirmed",
  "reissued",
  "finishing",
] as const);

export type CertificateAuthorityDamage = (typeof CERTIFICATE_AUTHORITY_DAMAGE)[number];
export type ServerCertificateDueReason = (typeof SERVER_CERTIFICATE_DUE_REASONS)[number];
export type ServerCertificateDamage = (typeof SERVER_CERTIFICATE_DAMAGE)[number];
export type CertificateRenewalFailureReason = (typeof CERTIFICATE_RENEWAL_FAILURES)[number];
export type CertificateRotationPhase = (typeof CERTIFICATE_ROTATION_PHASES)[number];

/** A certificate's own dates, RFC 3339 in UTC. */
export interface CertificateValidity {
  readonly notBefore: string;
  readonly notAfter: string;
}

/**
 * The installation CA that signs: `valid`, `keyless` when its key is kept off this server (nothing
 * can be renewed here until it is back), or `damaged`.
 */
export type CertificateAuthorityRecord =
  | ({ readonly state: "valid" } & CertificateValidity & CertificateRotation)
  | ({
      readonly state: "keyless";
      readonly reason: "missing-key";
    } & Partial<CertificateValidity> &
      CertificateRotation)
  | ({
      readonly state: "damaged";
      readonly reason: CertificateAuthorityDamage;
    } & CertificateRotation);

interface CertificateRotation {
  readonly rotation: CertificateRotationPhase;
}

export type ServerCertificateRecord =
  | ({ readonly id: InternalCertificateId; readonly state: "valid" } & CertificateValidity)
  | ({
      readonly id: InternalCertificateId;
      readonly state: "due";
      readonly reason: ServerCertificateDueReason;
    } & Partial<CertificateValidity>)
  | {
      readonly id: InternalCertificateId;
      readonly state: "damaged";
      readonly reason: ServerCertificateDamage;
    };

export interface CertificateRenewalFailure {
  readonly id: InternalCertificateId;
  readonly reason: CertificateRenewalFailureReason;
  /** When it failed, RFC 3339 in UTC. */
  readonly at: string;
}

export interface CertificatesSection {
  /** When the installer last read the certificates, RFC 3339 in UTC. */
  readonly inspectedAt: string;
  readonly authority: CertificateAuthorityRecord;
  /**
   * The site CA (`CERTIFICATES=private-ca`, ADR 0112 §3a): the browser-facing CA, separate from the
   * installation CA, that signs the `site` certificate. Present exactly when that certificate is.
   */
  readonly siteAuthority?: CertificateAuthorityRecord | undefined;
  /** Each server certificate the installation has, once, in {@link INTERNAL_CERTIFICATES}' order. */
  readonly servers: readonly ServerCertificateRecord[];
  /** The last renewal that failed, kept until that certificate is renewed. */
  readonly renewalFailure?: CertificateRenewalFailure | undefined;
}

/**
 * A proxy on another machine (ADR 0104 §13, ADR 0114 §3): the installer's last comparison of the
 * attended source-address check with the configuration as it now is, which Doctor cannot see from
 * inside its container. Present only for an installation with `PROXY_LISTEN`. No address, interface,
 * version or certificate is in it.
 */
export type RemoteProxyVerification =
  /** No attended check recorded for the current listener and clients. */
  | "unverified"
  /** A networking or security change invalidated the recorded check: the listener is closed. */
  | "invalidated"
  /** Docker's version changed since the check: the listener stays open, and the check is due again. */
  | "revalidate"
  | "verified"
  /** The configuration could not be compared: never counted as verified. */
  | "unknown";

/** Why the listener is held closed whatever else is in order, and what reopens it. */
export type RemoteProxyHold =
  | "revocation"
  | "restore"
  | "verification"
  | "invalidated"
  | "enforcement";

export interface RemoteProxySection {
  readonly verification: RemoteProxyVerification;
  readonly listener: "open" | "closed";
  readonly hold: RemoteProxyHold | null;
  /** When the installer last compared, RFC 3339 in UTC. */
  readonly checkedAt: string;
  /** When the attended check was recorded, if ever. */
  readonly verifiedAt: string | null;
}

/**
 * The managed proxy (`PROXY=caddy`; ADR 0112 §2, §6; slice S3b-2): its publicly trusted certificates,
 * **as the installer last read them**, before `publish` from the routing service's storage and after it
 * through the listener. Present only for an installation with `PROXY=caddy`.
 *
 * Each site is named by its place in `PUBLIC_HOSTNAMES` (1 for the first), never by its name: the
 * report holds no address, a host name included. `ekklesia-install status` names them on the host.
 */
export type ManagedProxyPhase =
  /**
   * Before `publish`: nothing answers on 443, and port 80 answers HTTP-01's certificate challenges alone
   * (with DNS-01, nothing at all).
   */
  "challenge-only" | "published";

/** ADR 0112 §6's states, each relative to the certificate's own lifetime: a warning when less than a
 * third is left, an error under 7 days. */
export const PUBLIC_CERTIFICATE_STATES = Object.freeze([
  "valid",
  "warning",
  "error",
  "expired",
] as const);
export type PublicCertificateState = (typeof PUBLIC_CERTIFICATE_STATES)[number];

/** Why a site's certificate could not be judged (`deploy/scripts/acme-check.mjs`): none in the
 * routing service's storage yet (`missing`), one there that can't be read, one with other names, from
 * another issuer, or not chaining to the public roots, one not valid yet; or, through the listener,
 * no answer in time, a failed handshake, a refused connection. `unchecked`: the check itself could not
 * run. */
export const PUBLIC_CERTIFICATE_PROBLEMS = Object.freeze([
  "missing",
  "unreadable",
  "names",
  "issuer",
  "chain",
  "not-yet-valid",
  "timeout",
  "handshake",
  "refused",
  "unchecked",
] as const);
export type PublicCertificateProblem = (typeof PUBLIC_CERTIFICATE_PROBLEMS)[number];

/** Why the routing service's last attempt to obtain or renew a site's certificate failed, from its own
 * certificate events, in fixed words: never the CA's message. */
export const PUBLIC_CERTIFICATE_FAILURES = Object.freeze([
  "connection",
  "dns",
  "unauthorized",
  "rate-limited",
  "rejected",
  "caa",
  // DNS-01 (S3b-3): the provider refused the record or was unreachable, the zone was not found, or the
  // record did not reach the zone's servers in time.
  "dns-provider",
  "dns-zone",
  "dns-propagation",
  "ca-unreachable",
  "other",
] as const);
export type PublicCertificateFailureReason = (typeof PUBLIC_CERTIFICATE_FAILURES)[number];

export interface PublicCertificateFailure {
  readonly reason: PublicCertificateFailureReason;
  /** When it failed, RFC 3339 in UTC. */
  readonly at: string;
}

export type ManagedProxySite = (
  | ({ readonly state: PublicCertificateState } & CertificateValidity)
  | { readonly state: "unavailable"; readonly reason: PublicCertificateProblem }
) & {
  /** The last attempt that failed, kept until one succeeds for this site. */
  readonly lastFailure?: PublicCertificateFailure | undefined;
};

/**
 * ADR 0112 §2 and ADR 0126: the installer's last comparison of the attended client-address check
 * (`ekklesia-install verify-client-addresses`, from a second machine) with the configuration as it now
 * is. No state closes the listener or changes rate limiting; each changes only what is reported.
 */
export type ManagedProxyClientAddresses =
  /** No check recorded, or one the configuration no longer matches (`clientAddressesReason`). */
  | "unverified"
  /** Docker's version changed since the check: due again, and never verified under the new one. */
  | "revalidate"
  | "verified";

export const MANAGED_PROXY_CLIENT_ADDRESSES: readonly ManagedProxyClientAddresses[] = Object.freeze(
  ["unverified", "revalidate", "verified"],
);

/** Why a recorded check no longer holds: what changed since it passed. */
export type ManagedProxyClientAddressChange =
  | "listen-address"
  | "daemon"
  | "listen-interface"
  | "binding"
  | "unreadable"
  | "docker-version";

export const MANAGED_PROXY_CLIENT_ADDRESS_CHANGES: readonly ManagedProxyClientAddressChange[] =
  Object.freeze([
    "listen-address",
    "daemon",
    "listen-interface",
    "binding",
    "unreadable",
    "docker-version",
  ]);

export interface ManagedProxySection {
  /** When the installer last read the certificates, RFC 3339 in UTC. */
  readonly inspectedAt: string;
  readonly phase: ManagedProxyPhase;
  /** ADR 0112 §2, ADR 0126: unverified until the attended check against this listener has passed. */
  readonly clientAddresses: ManagedProxyClientAddresses;
  /**
   * When the recorded check passed, RFC 3339 in UTC: with `verified` and `revalidate`, and with
   * `unverified` when a recorded check no longer holds. Absent when none was recorded.
   */
  readonly clientAddressesCheckedAt?: string | undefined;
  /**
   * What changed since the recorded check: `docker-version` with `revalidate`, another with
   * `unverified`. Absent with `verified`, and when none was recorded.
   */
  readonly clientAddressesReason?: ManagedProxyClientAddressChange | undefined;
  /** ADR 0125 §6: present, and true, only for an installation reached by its address alone. */
  readonly trial?: true | undefined;
  /** One per name of `PUBLIC_HOSTNAMES`, in its order. */
  readonly sites: readonly ManagedProxySite[];
}

/** At most this many sites: far more than any installation names, and a bound on what is read. */
export const MANAGED_PROXY_MAX_SITES = 64;

/** How an update of the platform ended (ADR 0152 §13), whoever asked for it, or that it didn't begin. */
export const REPORTED_UPDATE_RESULTS = Object.freeze(["installed", "undone", "missed"] as const);

export interface ReportedUpdate {
  readonly from: string;
  readonly to: string;
  /** When it ended, or didn't begin, RFC 3339 in UTC. */
  readonly at: string;
  readonly result: (typeof REPORTED_UPDATE_RESULTS)[number];
  /** Why it was undone or didn't begin; `null` for one that was installed. */
  readonly reason: PlatformUpdateReason | PlatformUpdateUndoneReason | null;
}

/** The platform's own updates; present once there was one, or something of one is left. */
export interface UpdatesSection {
  /** The last ones, the oldest first. */
  readonly history: readonly ReportedUpdate[];
  /** A copy that an update made of the database or the configuration is still here, and no update that it
   * belongs to (ADR 0152 §7). */
  readonly copyLeft: boolean;
  /** After an update the new version's own proxy didn't answer, so the one before it runs (ADR 0152 §4). */
  readonly oldProxy: boolean;
  /** An update could not be undone by itself. */
  readonly stuck: boolean;
}

export const REPORTED_UPDATES_MAX = 20;

export interface InstallationReport {
  readonly version: typeof INSTALLATION_REPORT_VERSION;
  readonly storageEncryption?: StorageEncryptionSection | undefined;
  readonly backups?: BackupsSection | undefined;
  readonly certificates?: CertificatesSection | undefined;
  readonly managedProxy?: ManagedProxySection | undefined;
  readonly remoteProxy?: RemoteProxySection | undefined;
  readonly updates?: UpdatesSection | undefined;
}

/** Why a report could not be used. Each has one fixed sentence in Doctor; none carries the file's
 * path or contents. */
export type InstallationReportProblem =
  | "not-absolute"
  | "missing"
  | "not-a-file"
  | "too-large"
  | "unreadable"
  | "not-json"
  | "wrong-format"
  | "unsupported-version"
  | "invalid";

/** Which rule an `invalid` report broke. */
export type InstallationReportRule =
  | "structure"
  | "timestamp"
  | "location-unknown"
  | "location-repeated"
  | "location-missing"
  | "result"
  | "confirmation"
  | "summary"
  | "backups"
  | "remote-proxy"
  | "certificates"
  | "managed-proxy"
  | "updates";

export type InstallationReportReading =
  | { readonly kind: "not-configured" }
  | {
      readonly kind: "unreadable";
      readonly problem: InstallationReportProblem;
      readonly rule?: InstallationReportRule | undefined;
    }
  | { readonly kind: "read"; readonly report: InstallationReport };

class InvalidReport extends Error {
  constructor(
    readonly problem: InstallationReportProblem,
    readonly rule?: InstallationReportRule,
  ) {
    super(problem);
  }
}

function invalid(rule: InstallationReportRule): never {
  throw new InvalidReport("invalid", rule);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object with exactly these required keys and no others but these optional ones. */
function exactObject(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (!isRecord(value)) invalid("structure");
  const keys = Object.keys(value);
  if (keys.some((key) => !required.includes(key) && !optional.includes(key))) invalid("structure");
  if (required.some((key) => !Object.hasOwn(value, key))) invalid("structure");
  return value;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  rule: InstallationReportRule,
): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) invalid(rule);
  return value as T;
}

/** A release's version, as `RELEASE` is given to the installer. */
const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/u;

/** RFC 3339, in UTC, to the second, and a real instant: what `date -u +%Y-%m-%dT%H:%M:%SZ` writes. */
function timestamp(value: unknown): string {
  if (typeof value !== "string") invalid("timestamp");
  const match = TIMESTAMP_PATTERN.exec(value);
  if (match === null) invalid("timestamp");
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime()) || instant.toISOString() !== `${value.slice(0, -1)}.000Z`) {
    invalid("timestamp");
  }
  return value;
}

/** Control and invisible formatting characters, which could rewrite or hide what a terminal shows. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** An operator's own words: one trimmed line of printable text, within a length. */
function operatorText(
  value: unknown,
  maximum: number,
  rule: InstallationReportRule = "confirmation",
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value ||
    UNPRINTABLE.test(value)
  ) {
    invalid(rule);
  }
  return value;
}

export const CONFIRMATION_BY_MAX_LENGTH = 120;
export const CONFIRMATION_HOW_MAX_LENGTH = 500;

const ALL_DETAILS: readonly StorageEncryptionDetail[] = [
  ...DETECTED_DETAILS,
  ...NOT_ENCRYPTED_DETAILS,
  ...UNCONFIRMED_DETAILS,
  ...FAILED_DETAILS,
  ...NOT_LOCAL_DETAILS,
];

/** The details each result may carry. An independent verification stands only over storage the
 * host judged and could not confirm (or a disk it saw no layer on, such as a self-encrypting drive),
 * never over an inspection that failed: a failed inspection never keeps an earlier confirmation. */
const DETAILS_BY_RESULT: Readonly<
  Record<StorageEncryptionResult, readonly StorageEncryptionDetail[]>
> = Object.freeze({
  detected: DETECTED_DETAILS,
  "independently-verified": [...NOT_ENCRYPTED_DETAILS, ...UNCONFIRMED_DETAILS],
  "not-encrypted": NOT_ENCRYPTED_DETAILS,
  "cannot-be-confirmed": [...UNCONFIRMED_DETAILS, ...FAILED_DETAILS],
});

function location(value: unknown, detectedAt: string): StorageEncryptionLocation {
  const entry = exactObject(value, ["id", "result", "detail"], ["confirmation"]);
  if (typeof entry.id !== "string") invalid("structure");
  const id = oneOf(entry.id, STORAGE_ENCRYPTION_LOCATIONS, "location-unknown");
  const result = oneOf(
    entry.result,
    ["detected", "independently-verified", "not-encrypted", "cannot-be-confirmed"] as const,
    "result",
  );
  const detail = oneOf(entry.detail, ALL_DETAILS, "result");

  if (id === "backup-share") {
    // Never inspected from this host (ADR 0102 §16): it is reported, and never counted.
    if (
      result !== "cannot-be-confirmed" ||
      !(NOT_LOCAL_DETAILS as readonly string[]).includes(detail)
    ) {
      invalid("result");
    }
  } else if (
    !DETAILS_BY_RESULT[result].includes(detail) ||
    (detail === "swap-off" && id !== "swap")
  ) {
    invalid("result");
  }

  const hasConfirmation = Object.hasOwn(entry, "confirmation");
  if (hasConfirmation !== (result === "independently-verified")) invalid("confirmation");
  if (!hasConfirmation) return Object.freeze({ detail, id, result });

  const record = exactObject(entry.confirmation, ["by", "how", "confirmedAt"]);
  let confirmedAt: string;
  try {
    confirmedAt = timestamp(record.confirmedAt);
  } catch {
    invalid("confirmation");
  }
  // Bound to an inspection: a confirmation the latest inspection has not checked against the storage
  // as it now is does not stand.
  if (confirmedAt > detectedAt) invalid("confirmation");
  return Object.freeze({
    confirmation: Object.freeze({
      by: operatorText(record.by, CONFIRMATION_BY_MAX_LENGTH),
      confirmedAt,
      how: operatorText(record.how, CONFIRMATION_HOW_MAX_LENGTH),
    }),
    detail,
    id,
    result,
  });
}

/** The weakest local result, with both kinds of confirmation counting as confirmed. */
export function storageEncryptionSummary(
  locations: readonly Pick<StorageEncryptionLocation, "id" | "result">[],
): StorageEncryptionSummary {
  const local = locations.filter((entry) => LOCAL_STORAGE_ENCRYPTION_LOCATIONS.includes(entry.id));
  if (local.some((entry) => entry.result === "not-encrypted")) return "not-encrypted";
  if (local.some((entry) => entry.result === "cannot-be-confirmed")) return "cannot-be-confirmed";
  return "confirmed";
}

function storageEncryptionSection(value: unknown): StorageEncryptionSection {
  const section = exactObject(value, ["detectedAt", "summary", "locations"]);
  const detectedAt = timestamp(section.detectedAt);
  if (!Array.isArray(section.locations)) invalid("structure");
  const locations = section.locations.map((entry) => location(entry, detectedAt));
  const seen = new Set<StorageEncryptionLocationId>();
  for (const entry of locations) {
    if (seen.has(entry.id)) invalid("location-repeated");
    seen.add(entry.id);
  }
  if (seen.size !== STORAGE_ENCRYPTION_LOCATIONS.length) invalid("location-missing");
  const summary = storageEncryptionSummary(locations);
  // Recomputed, and the file's own must agree: a summary that contradicts its locations means the
  // report was not written by the rules it claims, so none of it is trusted.
  if (section.summary !== summary) invalid("summary");
  return Object.freeze({
    detectedAt,
    locations: Object.freeze(
      [...locations].sort(
        (a, b) =>
          STORAGE_ENCRYPTION_LOCATIONS.indexOf(a.id) - STORAGE_ENCRYPTION_LOCATIONS.indexOf(b.id),
      ),
    ),
    summary,
  });
}

/** A certificate's dates: both or neither, each a real instant, the start not after the end. */
function validity(
  entry: Record<string, unknown>,
  required: boolean,
): CertificateValidity | undefined {
  const has = [Object.hasOwn(entry, "notBefore"), Object.hasOwn(entry, "notAfter")];
  if (has[0] !== has[1] || (required && !has[0])) invalid("certificates");
  if (!has[0]) return undefined;
  let dates: CertificateValidity;
  try {
    dates = { notBefore: timestamp(entry.notBefore), notAfter: timestamp(entry.notAfter) };
  } catch {
    invalid("certificates");
  }
  if (dates.notBefore > dates.notAfter) invalid("certificates");
  return dates;
}

function certificateAuthority(value: unknown): CertificateAuthorityRecord {
  if (!isRecord(value)) invalid("structure");
  const rotation = oneOf(value.rotation, CERTIFICATE_ROTATION_PHASES, "certificates");
  switch (value.state) {
    case "valid": {
      const entry = exactObject(value, ["state", "notBefore", "notAfter", "rotation"]);
      const dates = validity(entry, true) as CertificateValidity;
      return Object.freeze({ state: "valid", ...dates, rotation });
    }
    case "keyless": {
      const entry = exactObject(value, ["state", "reason", "rotation"], ["notBefore", "notAfter"]);
      const reason = oneOf(entry.reason, ["missing-key"] as const, "certificates");
      return Object.freeze({ state: "keyless", reason, ...validity(entry, false), rotation });
    }
    case "damaged": {
      const entry = exactObject(value, ["state", "reason", "rotation"]);
      const reason = oneOf(entry.reason, CERTIFICATE_AUTHORITY_DAMAGE, "certificates");
      return Object.freeze({ state: "damaged", reason, rotation });
    }
    default:
      return invalid("certificates");
  }
}

function serverCertificate(value: unknown): ServerCertificateRecord {
  if (!isRecord(value)) invalid("structure");
  const id = oneOf(value.id, INTERNAL_CERTIFICATES, "certificates");
  switch (value.state) {
    case "valid": {
      const entry = exactObject(value, ["id", "state", "notBefore", "notAfter"]);
      return Object.freeze({
        id,
        state: "valid",
        ...(validity(entry, true) as CertificateValidity),
      });
    }
    case "due": {
      const entry = exactObject(value, ["id", "state", "reason"], ["notBefore", "notAfter"]);
      const reason = oneOf(entry.reason, SERVER_CERTIFICATE_DUE_REASONS, "certificates");
      return Object.freeze({ id, state: "due", reason, ...validity(entry, false) });
    }
    case "damaged": {
      const entry = exactObject(value, ["id", "state", "reason"]);
      const reason = oneOf(entry.reason, SERVER_CERTIFICATE_DAMAGE, "certificates");
      return Object.freeze({ id, state: "damaged", reason });
    }
    default:
      return invalid("certificates");
  }
}

function certificatesSection(value: unknown): CertificatesSection {
  const section = exactObject(
    value,
    ["inspectedAt", "authority", "servers"],
    ["renewalFailure", "siteAuthority"],
  );
  const inspectedAt = timestamp(section.inspectedAt);
  const authority = certificateAuthority(section.authority);
  const siteAuthority =
    section.siteAuthority === undefined ? undefined : certificateAuthority(section.siteAuthority);
  if (!Array.isArray(section.servers)) invalid("structure");
  const servers = section.servers.map(serverCertificate);
  const seen = new Set(servers.map((entry) => entry.id));
  if (seen.size !== servers.length) invalid("certificates");
  if (REQUIRED_INTERNAL_CERTIFICATES.some((id) => !seen.has(id))) invalid("certificates");
  // The site certificate and the site CA come together, with private-ca, or not at all.
  if (seen.has("site") !== (siteAuthority !== undefined)) invalid("certificates");
  let renewalFailure: CertificateRenewalFailure | undefined;
  if (section.renewalFailure !== undefined) {
    const entry = exactObject(section.renewalFailure, ["id", "reason", "at"]);
    const id = oneOf(entry.id, INTERNAL_CERTIFICATES, "certificates");
    // A failure is the installation's own certificate's, so one it doesn't have is not a record.
    if (!seen.has(id)) invalid("certificates");
    let at: string;
    try {
      at = timestamp(entry.at);
    } catch {
      invalid("certificates");
    }
    renewalFailure = Object.freeze({
      id,
      reason: oneOf(entry.reason, CERTIFICATE_RENEWAL_FAILURES, "certificates"),
      at,
    });
  }
  return Object.freeze({
    inspectedAt,
    authority,
    ...(siteAuthority === undefined ? {} : { siteAuthority }),
    servers: Object.freeze(
      [...servers].sort(
        (a, b) => INTERNAL_CERTIFICATES.indexOf(a.id) - INTERNAL_CERTIFICATES.indexOf(b.id),
      ),
    ),
    ...(renewalFailure === undefined ? {} : { renewalFailure }),
  });
}

const REMOTE_PROXY_VERIFICATIONS: readonly RemoteProxyVerification[] = [
  "unverified",
  "invalidated",
  "revalidate",
  "verified",
  "unknown",
];
const REMOTE_PROXY_HOLDS: readonly RemoteProxyHold[] = [
  "revocation",
  "restore",
  "verification",
  "invalidated",
  "enforcement",
];

function remoteProxySection(value: unknown): RemoteProxySection {
  const section = exactObject(value, [
    "verification",
    "listener",
    "hold",
    "checkedAt",
    "verifiedAt",
  ]);
  const verification = oneOf(section.verification, REMOTE_PROXY_VERIFICATIONS, "remote-proxy");
  const listener = oneOf(section.listener, ["open", "closed"] as const, "remote-proxy");
  const hold =
    section.hold === null ? null : oneOf(section.hold, REMOTE_PROXY_HOLDS, "remote-proxy");
  const checkedAt = timestamp(section.checkedAt);
  const verifiedAt = section.verifiedAt === null ? null : timestamp(section.verifiedAt);
  // ADR 0114 §3: open only with a check that holds (or one due again after a Docker version change),
  // and nothing holding it closed. A report that says otherwise was not written by these rules.
  if (
    listener === "open" &&
    (hold !== null || (verification !== "verified" && verification !== "revalidate"))
  ) {
    invalid("remote-proxy");
  }
  if ((verification === "verified" || verification === "revalidate") && verifiedAt === null) {
    invalid("remote-proxy");
  }
  return Object.freeze({ checkedAt, hold, listener, verification, verifiedAt });
}

function managedProxySite(value: unknown): ManagedProxySite {
  if (!isRecord(value)) invalid("managed-proxy");
  const entry =
    value.state === "unavailable"
      ? exactObject(value, ["state", "reason"], ["lastFailure"])
      : exactObject(value, ["state", "notBefore", "notAfter"], ["lastFailure"]);
  let lastFailure: PublicCertificateFailure | undefined;
  if (entry.lastFailure !== undefined) {
    const failure = exactObject(entry.lastFailure, ["reason", "at"]);
    lastFailure = Object.freeze({
      reason: oneOf(failure.reason, PUBLIC_CERTIFICATE_FAILURES, "managed-proxy"),
      at: timestamp(failure.at),
    });
  }
  const failure = lastFailure === undefined ? {} : { lastFailure };
  if (entry.state === "unavailable") {
    return Object.freeze({
      state: "unavailable",
      reason: oneOf(entry.reason, PUBLIC_CERTIFICATE_PROBLEMS, "managed-proxy"),
      ...failure,
    });
  }
  const state = oneOf(entry.state, PUBLIC_CERTIFICATE_STATES, "managed-proxy");
  const notBefore = timestamp(entry.notBefore);
  const notAfter = timestamp(entry.notAfter);
  if (notBefore > notAfter) invalid("managed-proxy");
  return Object.freeze({ state, notBefore, notAfter, ...failure });
}

function managedProxySection(value: unknown): ManagedProxySection {
  const section = exactObject(
    value,
    ["inspectedAt", "phase", "clientAddresses", "sites"],
    ["trial", "clientAddressesCheckedAt", "clientAddressesReason"],
  );
  const inspectedAt = timestamp(section.inspectedAt);
  const phase = oneOf(section.phase, ["challenge-only", "published"] as const, "managed-proxy");
  const clientAddresses = oneOf(
    section.clientAddresses,
    MANAGED_PROXY_CLIENT_ADDRESSES,
    "managed-proxy",
  );
  const checkedAt =
    section.clientAddressesCheckedAt === undefined
      ? undefined
      : timestamp(section.clientAddressesCheckedAt);
  const reason =
    section.clientAddressesReason === undefined
      ? undefined
      : oneOf(section.clientAddressesReason, MANAGED_PROXY_CLIENT_ADDRESS_CHANGES, "managed-proxy");
  // ADR 0126: a check holds, is due again after Docker's version changed, or no longer holds for a
  // named change; a report without a recorded check carries neither field. Anything else was not
  // written by these rules.
  const consistent =
    clientAddresses === "verified"
      ? checkedAt !== undefined && reason === undefined
      : clientAddresses === "revalidate"
        ? checkedAt !== undefined && reason === "docker-version"
        : (checkedAt === undefined) === (reason === undefined) && reason !== "docker-version";
  if (!consistent) invalid("managed-proxy");
  if (section.trial !== undefined && section.trial !== true) invalid("managed-proxy");
  if (
    !Array.isArray(section.sites) ||
    section.sites.length === 0 ||
    section.sites.length > MANAGED_PROXY_MAX_SITES
  ) {
    invalid("managed-proxy");
  }
  const sites = (section.sites as unknown[]).map(managedProxySite);
  return Object.freeze({
    inspectedAt,
    phase,
    clientAddresses,
    ...(checkedAt === undefined ? {} : { clientAddressesCheckedAt: checkedAt }),
    ...(reason === undefined ? {} : { clientAddressesReason: reason }),
    ...(section.trial === true ? { trial: true as const } : {}),
    sites: Object.freeze(sites),
  });
}

function reportedUpdate(value: unknown): ReportedUpdate {
  const entry = exactObject(value, ["from", "to", "at", "result", "reason"]);
  const releaseOf = (version: unknown): string =>
    typeof version === "string" && version.length <= 64 && RELEASE_VERSION.test(version)
      ? version
      : invalid("updates");
  const result = oneOf(entry.result, REPORTED_UPDATE_RESULTS, "updates");
  if (result === "installed" && entry.reason !== null) invalid("updates");
  return Object.freeze({
    from: releaseOf(entry.from),
    to: releaseOf(entry.to),
    at: timestamp(entry.at),
    result,
    reason:
      result === "installed"
        ? null
        : oneOf(
            entry.reason,
            result === "undone" ? PLATFORM_UPDATE_UNDONE_REASONS : PLATFORM_UPDATE_REASONS,
            "updates",
          ),
  });
}

function updatesSection(value: unknown): UpdatesSection {
  const { copyLeft, history, oldProxy, stuck } = exactObject(value, [
    "history",
    "copyLeft",
    "oldProxy",
    "stuck",
  ]);
  if (
    !Array.isArray(history) ||
    history.length > REPORTED_UPDATES_MAX ||
    typeof copyLeft !== "boolean" ||
    typeof oldProxy !== "boolean" ||
    typeof stuck !== "boolean"
  ) {
    invalid("updates");
  }
  return Object.freeze({
    history: Object.freeze((history as unknown[]).map(reportedUpdate)),
    copyLeft,
    oldProxy,
    stuck,
  });
}

/**
 * Validates a parsed report. Throws nothing: an unusable report is a reading, with a fixed reason.
 */
/** One protection: its id in the report's order, and the operator's record exactly when there is one. */
function backupProtection(value: unknown, expected: BackupProtectionId): BackupProtection {
  if (!isRecord(value) || value.id !== expected) invalid("backups");
  const state = oneOf(value.state, ["operator-confirmed", "known-absent", "unverified"], "backups");
  if (state === "unverified") {
    if (Object.keys(value).length !== 2) invalid("backups");
    return Object.freeze({ id: expected, state });
  }
  const entry = exactObject(value, ["id", "state", "recordedAt", "by", "note"]);
  let recordedAt: string;
  try {
    recordedAt = timestamp(entry.recordedAt);
  } catch {
    invalid("backups");
  }
  return Object.freeze({
    id: expected,
    state,
    record: Object.freeze({
      recordedAt,
      by: operatorText(entry.by, CONFIRMATION_BY_MAX_LENGTH, "backups"),
      note: operatorText(entry.note, BACKUP_NOTE_MAX_LENGTH, "backups"),
    }),
  });
}

function backupTimestamp(value: unknown): string {
  try {
    return timestamp(value);
  } catch {
    invalid("backups");
  }
}

function backupRunId(value: unknown): string {
  if (typeof value !== "string" || !BACKUP_RUN_PATTERN.test(value)) invalid("backups");
  return value;
}

/** The runs, consistent with themselves as the installer writes them: a run that succeeded is the
 * last success, and only a run says it found an earlier run's staging. */
function backupRuns(value: unknown): BackupRuns {
  const entry = exactObject(
    value,
    ["warnAfterHours", "stagingLeft"],
    [
      "firstDueAt",
      "firstStartedAt",
      "startedAt",
      "last",
      "lastSuccess",
      "checkSchedule",
      "checkScheduledAt",
      "lastCheck",
      "lastCheckPass",
    ],
  );
  const hours = entry.warnAfterHours;
  if (
    typeof hours !== "number" ||
    !Number.isInteger(hours) ||
    hours < BACKUP_WARN_HOURS_MIN ||
    hours > BACKUP_WARN_HOURS_MAX
  ) {
    invalid("backups");
  }
  if (typeof entry.stagingLeft !== "boolean") invalid("backups");
  let last: BackupRun | undefined;
  if (entry.last !== undefined) {
    const run = exactObject(entry.last, ["run", "result", "completedAt"]);
    last = Object.freeze({
      run: backupRunId(run.run),
      result: oneOf(run.result, ["succeeded", "failed"], "backups"),
      completedAt: backupTimestamp(run.completedAt),
    });
  }
  let lastSuccess: BackupSuccess | undefined;
  if (entry.lastSuccess !== undefined) {
    const run = exactObject(entry.lastSuccess, ["run", "completedAt"]);
    lastSuccess = Object.freeze({
      run: backupRunId(run.run),
      completedAt: backupTimestamp(run.completedAt),
    });
  }
  if (
    last?.result === "succeeded" &&
    (lastSuccess?.run !== last.run || lastSuccess.completedAt !== last.completedAt)
  ) {
    invalid("backups");
  }
  if (entry.stagingLeft && last === undefined) invalid("backups");
  // The first backup is due only until it has started, and under way only while no run has ended.
  if (entry.firstStartedAt !== undefined && last !== undefined) invalid("backups");
  if (entry.firstDueAt !== undefined && (last ?? entry.firstStartedAt) !== undefined) {
    invalid("backups");
  }
  const firstDueAt = entry.firstDueAt === undefined ? undefined : backupTimestamp(entry.firstDueAt);
  const firstStartedAt =
    entry.firstStartedAt === undefined ? undefined : backupTimestamp(entry.firstStartedAt);
  const startedAt = entry.startedAt === undefined ? undefined : backupTimestamp(entry.startedAt);
  let checkSchedule: string | undefined;
  if (entry.checkSchedule !== undefined) {
    if (
      typeof entry.checkSchedule !== "string" ||
      !BACKUP_CHECK_SCHEDULE_PATTERN.test(entry.checkSchedule)
    ) {
      invalid("backups");
    }
    checkSchedule = entry.checkSchedule;
  }
  let checkScheduledAt: string | undefined;
  if (entry.checkScheduledAt !== undefined) {
    // A start without a schedule contradicts itself.
    if (checkSchedule === undefined) invalid("backups");
    checkScheduledAt = backupTimestamp(entry.checkScheduledAt);
  }
  let lastCheck: BackupCheck | undefined;
  if (entry.lastCheck !== undefined) {
    const check = exactObject(entry.lastCheck, ["check", "result", "completedAt"], ["run"]);
    lastCheck = Object.freeze({
      check: backupRunId(check.check),
      result: oneOf(check.result, ["passed", "failed"], "backups"),
      completedAt: backupTimestamp(check.completedAt),
      ...(check.run === undefined ? {} : { run: backupRunId(check.run) }),
    });
  }
  let lastCheckPass: BackupCheckPass | undefined;
  if (entry.lastCheckPass !== undefined) {
    const pass = exactObject(entry.lastCheckPass, ["check", "completedAt", "run"]);
    lastCheckPass = Object.freeze({
      check: backupRunId(pass.check),
      completedAt: backupTimestamp(pass.completedAt),
      run: backupRunId(pass.run),
    });
  }
  // A check that passed checked a run, and is the last that passed.
  if (
    lastCheck?.result === "passed" &&
    (lastCheck.run === undefined ||
      lastCheckPass?.check !== lastCheck.check ||
      lastCheckPass.completedAt !== lastCheck.completedAt ||
      lastCheckPass.run !== lastCheck.run)
  ) {
    invalid("backups");
  }
  return Object.freeze({
    warnAfterHours: hours,
    ...(firstDueAt === undefined ? {} : { firstDueAt }),
    ...(firstStartedAt === undefined ? {} : { firstStartedAt }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(last === undefined ? {} : { last }),
    ...(lastSuccess === undefined ? {} : { lastSuccess }),
    stagingLeft: entry.stagingLeft,
    ...(checkSchedule === undefined ? {} : { checkSchedule }),
    ...(checkScheduledAt === undefined ? {} : { checkScheduledAt }),
    ...(lastCheck === undefined ? {} : { lastCheck }),
    ...(lastCheckPass === undefined ? {} : { lastCheckPass }),
  });
}

const ANCHOR_SEQUENCE_PATTERN = /^(?:0|[1-9]\d{0,18})$/u;

/** The anchors, consistent with themselves: an attempt that succeeded is the last copy. */
function backupAnchors(value: unknown): BackupAnchors {
  const entry = exactObject(value, ["lastAttempt"], ["lastCopy"]);
  const attempt = exactObject(entry.lastAttempt, ["result", "at"]);
  const lastAttempt = Object.freeze({
    result: oneOf(attempt.result, ["succeeded", "failed"], "backups"),
    at: backupTimestamp(attempt.at),
  });
  let lastCopy: BackupAnchors["lastCopy"];
  if (entry.lastCopy !== undefined) {
    const copy = exactObject(entry.lastCopy, ["at"], ["through"]);
    if (
      copy.through !== undefined &&
      (typeof copy.through !== "string" || !ANCHOR_SEQUENCE_PATTERN.test(copy.through))
    ) {
      invalid("backups");
    }
    lastCopy = Object.freeze({
      at: backupTimestamp(copy.at),
      ...(copy.through === undefined ? {} : { through: copy.through as string }),
    });
  }
  if (lastAttempt.result === "succeeded" && lastCopy?.at !== lastAttempt.at) invalid("backups");
  return Object.freeze({ lastAttempt, ...(lastCopy === undefined ? {} : { lastCopy }) });
}

function backupsSection(value: unknown): BackupsSection {
  if (!isRecord(value)) invalid("structure");
  if (value.destination === "not-configured") {
    exactObject(value, ["destination"]);
    return Object.freeze({ destination: "not-configured" });
  }
  if (value.destination !== "share") invalid("backups");
  const section = exactObject(
    value,
    ["destination", "protections"],
    ["transport", "runs", "anchors"],
  );
  let transport: BackupTransport | undefined;
  if (section.transport !== undefined) {
    const entry = exactObject(section.transport, ["state", "checkedAt"]);
    const state = oneOf(entry.state, ["encrypted", "not-encrypted", "not-mounted"], "backups");
    let checkedAt: string;
    try {
      checkedAt = timestamp(entry.checkedAt);
    } catch {
      invalid("backups");
    }
    transport = Object.freeze({ state, checkedAt });
  }
  if (
    !Array.isArray(section.protections) ||
    section.protections.length !== BACKUP_PROTECTIONS.length
  ) {
    invalid("backups");
  }
  const protections = BACKUP_PROTECTIONS.map((id, index) =>
    backupProtection((section.protections as unknown[])[index], id),
  );
  return Object.freeze({
    destination: "share",
    ...(transport === undefined ? {} : { transport }),
    ...(section.runs === undefined ? {} : { runs: backupRuns(section.runs) }),
    ...(section.anchors === undefined ? {} : { anchors: backupAnchors(section.anchors) }),
    protections: Object.freeze(protections),
  });
}

export function parseInstallationReport(value: unknown): InstallationReportReading {
  try {
    if (!isRecord(value) || value.format !== INSTALLATION_REPORT_FORMAT) {
      throw new InvalidReport("wrong-format");
    }
    if (value.version !== INSTALLATION_REPORT_VERSION) {
      throw new InvalidReport("unsupported-version");
    }
    const report = exactObject(
      value,
      ["format", "version"],
      ["storageEncryption", "backups", "remoteProxy", "certificates", "managedProxy", "updates"],
    );
    return Object.freeze({
      kind: "read",
      report: Object.freeze({
        version: INSTALLATION_REPORT_VERSION,
        ...(report.storageEncryption === undefined
          ? {}
          : { storageEncryption: storageEncryptionSection(report.storageEncryption) }),
        ...(report.backups === undefined ? {} : { backups: backupsSection(report.backups) }),
        ...(report.remoteProxy === undefined
          ? {}
          : { remoteProxy: remoteProxySection(report.remoteProxy) }),
        ...(report.certificates === undefined
          ? {}
          : { certificates: certificatesSection(report.certificates) }),
        ...(report.managedProxy === undefined
          ? {}
          : { managedProxy: managedProxySection(report.managedProxy) }),
        ...(report.updates === undefined ? {} : { updates: updatesSection(report.updates) }),
      }),
    });
  } catch (error) {
    if (error instanceof InvalidReport) {
      return Object.freeze({
        kind: "unreadable",
        problem: error.problem,
        ...(error.rule === undefined ? {} : { rule: error.rule }),
      });
    }
    throw error;
  }
}

function unreadable(problem: InstallationReportProblem): InstallationReportReading {
  return Object.freeze({ kind: "unreadable", problem });
}

/**
 * Reads and validates the report at `file` (`EKKLESIA_INSTALLATION_REPORT_FILE`). Unset or blank is
 * `not-configured`. The file must be an absolute path to a regular file of at most
 * {@link INSTALLATION_REPORT_MAX_BYTES}, in UTF-8 JSON. It is opened without blocking, so a named
 * pipe or a device can never hang Doctor, and never read past its limit.
 */
export async function readInstallationReportFile(
  file: string | undefined,
): Promise<InstallationReportReading> {
  if (file === undefined || file.trim() === "") return Object.freeze({ kind: "not-configured" });
  if (!path.isAbsolute(file)) return unreadable("not-absolute");

  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return unreadable(code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable");
  }
  let bytes: Buffer;
  try {
    const status = await handle.stat();
    if (!status.isFile()) return unreadable("not-a-file");
    if (status.size > INSTALLATION_REPORT_MAX_BYTES) return unreadable("too-large");
    // Read one byte past the limit, so a file that grew after `stat` is still refused.
    const buffer = Buffer.alloc(INSTALLATION_REPORT_MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > INSTALLATION_REPORT_MAX_BYTES) return unreadable("too-large");
    bytes = buffer.subarray(0, length);
  } catch {
    return unreadable("unreadable");
  } finally {
    await handle.close().catch(() => undefined);
  }

  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return unreadable("not-json");
  }
  return parseInstallationReport(value);
}
