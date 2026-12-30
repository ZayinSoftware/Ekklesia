import {
  type EncryptionEnvironment,
  type EncryptionSetup,
  encryptionActivationFor,
  NO_ENCRYPTION_SETUP,
  RECOVERY_KIT_COPIES_REQUIRED,
} from "../encryption/activation.js";
import type { EncryptionDiagnosis, RootKeyFinding } from "../encryption/diagnosis.js";
import type { EncryptionUnavailableReason } from "../encryption/errors.js";

/**
 * `pnpm doctor`'s checks of platform encryption (ADR 0081 §3 and §4; plan task 50):
 *
 * - `security.encryption`: whether encryption is active, from the activation record. Inactive is this
 *   release's expected state in production, not a fault an operator can fix, so it passes.
 * - `encryption.provider`: whether this host holds the root key the database names.
 * - `encryption.keys`: whether every stored key opens, and each domain key's check value verifies. No
 *   one's data is decrypted.
 * - `encryption.kit`: whether two copies of the recovery kit are recorded.
 *
 * An installation with no root key has encrypted nothing, so all of them pass there. A failure says
 * what to do next. Nothing here names a path, a key, or whose data a key protects: at most a key
 * domain, which names a kind of data, and the first part of the root key's fingerprint.
 */
export type EncryptionCheckId =
  | "security.encryption"
  | "encryption.provider"
  | "encryption.keys"
  | "encryption.kit";

export interface EncryptionCheck {
  readonly id: EncryptionCheckId;
  readonly status: "failure" | "pass" | "skipped" | "warning";
  readonly summary: string;
  readonly details: readonly string[];
}

export type EncryptionReading =
  | { readonly kind: "read"; readonly diagnosis: EncryptionDiagnosis }
  /** Migration 0028 is not applied yet, so nothing can be encrypted. */
  | { readonly kind: "not-installed" }
  /** PostgreSQL did not answer, or none is configured. */
  | { readonly kind: "not-read" }
  | { readonly kind: "unreadable" };

function check(
  id: EncryptionCheckId,
  status: EncryptionCheck["status"],
  summary: string,
  details: readonly string[] = [],
): EncryptionCheck {
  return Object.freeze({ details: Object.freeze([...details]), id, status, summary });
}

function activationCheck(
  environment: EncryptionEnvironment,
  setup: EncryptionSetup,
  protectedLevels: string,
): EncryptionCheck {
  const activation = encryptionActivationFor(environment, setup);
  if (!activation.active) {
    return check("security.encryption", "pass", "Encryption not activated", [
      "Encryption is activated in a later release. Until then this installation stores no encrypted data, and workflows that need it are unavailable.",
      protectedLevels,
    ]);
  }
  return activation.basis === "development"
    ? check("security.encryption", "pass", "Encryption available for development", [
        protectedLevels,
      ])
    : check("security.encryption", "pass", "Encryption activated", [protectedLevels]);
}

const shortFingerprint = (fingerprint: string) => `${fingerprint.slice(0, 16)}…`;

/** What to do about a root key that cannot be used. */
const PROVIDER_NEXT_STEPS: Readonly<Partial<Record<EncryptionUnavailableReason, string>>> =
  Object.freeze({
    "not-configured":
      "Set EKKLESIA_ENCRYPTION_KEY_DIR to the directory that holds the root key file.",
    "provider-unavailable":
      "Give the key directory (mode 700) and its file (mode 600) to the API's user alone, or put the file back from its copy if it is damaged.",
    "root-mismatch":
      "This host holds another installation's root key, or a newer one. Put back the file with the fingerprint above.",
    "root-missing": "Put the root key file back from its copy.",
  });

function providerCheck(
  environment: EncryptionEnvironment,
  setup: EncryptionSetup,
  root: RootKeyFinding,
): EncryptionCheck {
  if (root.state === "none") {
    const activation = encryptionActivationFor(environment, setup);
    if (activation.active && activation.basis === "recorded") {
      return check("encryption.provider", "failure", "Encryption is activated without a root key", [
        "Nothing can be encrypted. Finish the activation: it creates the root key.",
      ]);
    }
    return check("encryption.provider", "pass", "No root key, and nothing encrypted", [
      ...(activation.active
        ? ["For development, pnpm encryption:root-key -- create makes one."]
        : []),
    ]);
  }
  const named = `Version ${root.version}, fingerprint ${shortFingerprint(root.fingerprint)}`;
  if (root.state === "held") {
    return check("encryption.provider", "pass", "Root key held by this host", [named]);
  }
  return check("encryption.provider", "failure", "Root key unusable: encrypted data unavailable", [
    `${named}: ${root.reason}${root.code === undefined ? "" : ` (${root.code})`}.`,
    PROVIDER_NEXT_STEPS[root.reason] ?? "Check the key directory.",
    "Never create another root key in its place: it could not read what is already encrypted.",
  ]);
}

const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function keysCheck(diagnosis: EncryptionDiagnosis): EncryptionCheck {
  if (diagnosis.root.state === "none") {
    return check("encryption.keys", "pass", "No encryption keys");
  }
  const counts = `${countOf(diagnosis.domainKeys, "domain key")}, ${countOf(diagnosis.dataKeys, "data key")}`;
  if (diagnosis.root.state === "unusable") {
    return check("encryption.keys", "skipped", "Encryption keys not checked", [
      `${counts}. They can be checked only with the root key.`,
    ]);
  }
  if (diagnosis.damagedDomains.length > 0) {
    return check("encryption.keys", "failure", "Encryption keys damaged", [
      `A key does not open, or its check value does not verify, in: ${diagnosis.damagedDomains.join(", ")}.`,
      "What those keys encrypted is unavailable. Restore the database from a backup made before the damage.",
    ]);
  }
  return check("encryption.keys", "pass", "Encryption keys verified", [counts]);
}

function kitCheck(
  environment: EncryptionEnvironment,
  setup: EncryptionSetup,
  root: RootKeyFinding,
): EncryptionCheck {
  if (environment === "development" || (root.state === "none" && !setup.activated)) {
    return check("encryption.kit", "pass", "No recovery kit needed");
  }
  const count = setup.recoveryKitCopies;
  const copies = `${count} ${count === 1 ? "copy" : "copies"} recorded`;
  return count < RECOVERY_KIT_COPIES_REQUIRED
    ? check("encryption.kit", "warning", "Recovery kit copies missing", [
        `${copies}. Keep at least two, in separate places.`,
      ])
    : check("encryption.kit", "pass", "Recovery kit recorded", [copies]);
}

/** All four checks. `protectedLevels` is the line that says whether protected permissions may be
 * used, which the authorization rules decide. */
export function encryptionChecks(
  reading: EncryptionReading,
  context: {
    readonly environment: EncryptionEnvironment;
    readonly protectedLevels: string;
  },
): readonly EncryptionCheck[] {
  const { environment, protectedLevels } = context;
  if (reading.kind === "not-read" || reading.kind === "unreadable") {
    const detail =
      reading.kind === "not-read"
        ? "A successful PostgreSQL connection is required."
        : "The encryption tables could not be read safely.";
    return Object.freeze([
      check(
        "security.encryption",
        reading.kind === "not-read" ? "skipped" : "failure",
        reading.kind === "not-read" ? "Encryption not checked" : "Encryption state unavailable",
        [detail, protectedLevels],
      ),
      check("encryption.provider", "skipped", "Root key not checked", [detail]),
      check("encryption.keys", "skipped", "Encryption keys not checked", [detail]),
      check("encryption.kit", "skipped", "Recovery kit not checked", [detail]),
    ]);
  }
  const diagnosis: EncryptionDiagnosis =
    reading.kind === "read"
      ? reading.diagnosis
      : {
          damagedDomains: [],
          dataKeys: 0,
          domainKeys: 0,
          root: { state: "none" },
          setup: NO_ENCRYPTION_SETUP,
        };
  const { root, setup } = diagnosis;
  return Object.freeze([
    activationCheck(environment, setup, protectedLevels),
    providerCheck(environment, setup, root),
    keysCheck(diagnosis),
    kitCheck(environment, setup, root),
  ]);
}
