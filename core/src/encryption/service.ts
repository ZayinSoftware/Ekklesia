import type { EncryptionEnvironment } from "./activation.js";
import { encryptionIntegrityFailureRecord, encryptionKeysUnavailableRecord } from "./audit.js";
import {
  assertEncryptionField,
  assertEncryptionRecordId,
  type EncryptionDomain,
  encryptionDomainName,
} from "./domains.js";
import { openEnvelope, parseEnvelope, sealEnvelope } from "./envelope.js";
import { EncryptionError, type EncryptionUnavailableReason, isEncryptionError } from "./errors.js";
import type { ConnectEncryptionKeys } from "./key-connection.js";
import { createKeyring, type KeyringLimits } from "./keyring.js";
import { Protected } from "./protected.js";
import type { EncryptionKeyProvider } from "./provider.js";

/**
 * Platform encryption for Core's own code (ADR 0081; plan task 50): seals a value for one place, and
 * opens it only from that place.
 *
 * **Nothing uses it yet, and no module can reach it.** Core's own domains come with plan tasks 51 and
 * 52, and the service a module is handed, with its permission check, with task 53. What protects data
 * here is who holds the keys, not who may call: a caller must have authorized the read already.
 *
 * It protects data at rest, in dumps, backups, and the hands of someone holding only the database's
 * credentials. It does not protect data from code in this process or from the host's administrator,
 * and it is not end-to-end encryption (ADR 0081 §1).
 */

/** The longest value sealed in one piece, in UTF-8 bytes. Larger content belongs in a file, which is
 * encrypted as it streams (ADR 0081 §6, plan task 54). */
export const SEALED_VALUE_MAX_BYTES = 4 * 1024 * 1024;

/** This many integrity failures in one domain within the window raise the alert (ADR 0081 §2). */
export const INTEGRITY_ALERT_FAILURES = 5;
export const INTEGRITY_ALERT_WINDOW_MS = 10 * 60_000;

export interface SealInput {
  readonly domain: EncryptionDomain;
  /** The field's stable logical id, never a column's name. */
  readonly field: string;
  readonly recordId: string;
  readonly value: string;
}

export interface OpenInput {
  readonly domain: EncryptionDomain;
  readonly field: string;
  readonly recordId: string;
  readonly envelope: string;
}

export type EncryptionStatus =
  | { readonly state: "available" }
  | { readonly state: "unavailable"; readonly reason: EncryptionUnavailableReason };

/** `status`, with the domains whose own key is damaged while the root key is sound. */
export type EncryptionKeyCheck =
  | { readonly state: "available"; readonly damagedDomains: readonly string[] }
  | Extract<EncryptionStatus, { readonly state: "unavailable" }>;

export interface EncryptionService {
  seal(input: SealInput): Promise<string>;
  open(input: OpenInput): Promise<Protected<string>>;
  /** Whether encrypted data can be read and written now, and if not, why. Never throws. */
  status(): Promise<EncryptionStatus>;
  /** As `status`, and tries every domain's key against its check value (ADR 0081 §3). A damaged one
   * makes its own domain unavailable and no other. Reads nobody's data. Never throws. */
  checkKeys(): Promise<EncryptionKeyCheck>;
}

/** Where the two failure records go: the API's boundary recorder. */
export interface EncryptionFailureRecorder {
  record(record: { readonly input: ReturnType<typeof encryptionKeysUnavailableRecord> }): void;
}

export interface EncryptionServiceOptions {
  /** Opens the connection key work runs on: never one from a pool (`key-connection.ts`). */
  readonly connect: ConnectEncryptionKeys;
  readonly provider: EncryptionKeyProvider | undefined;
  readonly environment: EncryptionEnvironment;
  readonly recorder?: EncryptionFailureRecorder;
  readonly now?: () => number;
  /** For tests. */
  readonly limits?: Partial<KeyringLimits>;
}

function sealableValue(value: unknown): string {
  // A lone surrogate would be stored as another character, so it is refused, never changed.
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    Buffer.byteLength(value, "utf8") > SEALED_VALUE_MAX_BYTES
  ) {
    throw new EncryptionError("ENCRYPTION_INPUT_INVALID");
  }
  return value;
}

export function createEncryptionService(options: EncryptionServiceOptions): EncryptionService {
  const now = options.now ?? (() => Date.now());
  const keyring = createKeyring({
    connect: options.connect,
    environment: options.environment,
    onKeysUnavailable: (reason) =>
      options.recorder?.record({ input: encryptionKeysUnavailableRecord(reason) }),
    provider: options.provider,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });

  const failures = new Map<string, { since: number; count: number }>();
  const countIntegrityFailure = (domain: EncryptionDomain): void => {
    const name = encryptionDomainName(domain);
    const current = failures.get(name);
    const counted =
      current === undefined || now() - current.since >= INTEGRITY_ALERT_WINDOW_MS
        ? { count: 0, since: now() }
        : current;
    counted.count += 1;
    failures.set(name, counted);
    if (counted.count === INTEGRITY_ALERT_FAILURES) {
      options.recorder?.record({
        input: encryptionIntegrityFailureRecord(domain, counted.count),
      });
    }
  };

  const unavailable = (error: unknown) =>
    Object.freeze({
      reason: (isEncryptionError(error) ? error.reason : undefined) ?? ("database" as const),
      state: "unavailable" as const,
    });

  return Object.freeze({
    async seal(input: SealInput): Promise<string> {
      const { domain, field, recordId } = input;
      assertEncryptionField(field);
      assertEncryptionRecordId(recordId);
      const value = sealableValue(input.value);
      const { id, key } = await keyring.encryptingKey(domain);
      return sealEnvelope(key, id, { field, owner: domain.owner, recordId }, value);
    },

    async open(input: OpenInput): Promise<Protected<string>> {
      const { domain, field, recordId } = input;
      assertEncryptionField(field);
      assertEncryptionRecordId(recordId);
      try {
        const envelope = parseEnvelope(input.envelope);
        const found = await keyring.decryptingKey(domain, envelope.keyRef);
        if (found === undefined) {
          throw new EncryptionError("INTEGRITY_FAILURE");
        }
        return new Protected(
          openEnvelope(found.key, envelope, { field, owner: domain.owner, recordId }),
        );
      } catch (error) {
        if (isEncryptionError(error, "INTEGRITY_FAILURE")) {
          countIntegrityFailure(domain);
        }
        throw error;
      }
    },

    async status(): Promise<EncryptionStatus> {
      try {
        await keyring.assertAvailable();
        return Object.freeze({ state: "available" as const });
      } catch (error) {
        return unavailable(error);
      }
    },

    async checkKeys(): Promise<EncryptionKeyCheck> {
      try {
        const damagedDomains = await keyring.damagedDomains();
        return Object.freeze({ damagedDomains, state: "available" as const });
      } catch (error) {
        return unavailable(error);
      }
    },
  });
}
