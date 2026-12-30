import type { EncryptionEnvironment } from "./activation.js";
import {
  encryptionIntegrityFailureRecord,
  encryptionKeysUnavailableRecord,
  ledgerProblemRecord,
} from "./audit.js";
import type { DestructionPass, DestructionRequest } from "./destruction.js";
import {
  assertEncryptionField,
  assertEncryptionRecordId,
  assertEncryptionSubject,
  type EncryptionDomain,
  type EncryptionSubject,
  encryptionDomainName,
} from "./domains.js";
import { openEnvelope, parseEnvelope, sealEnvelope } from "./envelope.js";
import { EncryptionError, type EncryptionUnavailableReason, isEncryptionError } from "./errors.js";
import { type HeldData, type HoldCheck, holdsNotRegistered } from "./holds.js";
import type { ConnectEncryptionKeys } from "./key-connection.js";
import { createKeyring, type Keyring, type KeyringLimits } from "./keyring.js";
import type { LedgerFile } from "./ledger-file.js";
import type { HoldCoverage } from "./ledger-store.js";
import { lookupToken, normalizeLookupValue } from "./lookup.js";
import { Protected, SHREDDED, type Shredded } from "./protected.js";
import type { EncryptionKeyProvider } from "./provider.js";
import type { EncryptionQueryable, KeyTarget } from "./store.js";

/**
 * Platform encryption for Core's own code (ADR 0081; plan tasks 50 and 51): seals a value for one
 * place, opens it only from that place, and destroys the keys of what is deleted.
 *
 * **Nothing uses it yet, and no module can reach it.** Core's own domains come with plan task 52, and
 * the service a module is handed, with its permission check, with task 53. What protects data here is
 * who holds the keys, not who may call: a caller must have authorized the read already.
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

/**
 * What a value belongs to, which decides what deleting that thing makes unreadable (ADR 0081 §3 and
 * §8):
 *
 * - `domain`, the default: the church's own data, under the domain's shared key. Deleting a record
 *   deletes its row, and nothing else.
 * - `subject`: data about **exactly one** person, household, or Account. Never a note about two people:
 *   deleting one of them would destroy the other's.
 * - `record`, `object`: one record, named by `recordId`, or one stored object. With `subject`, when it
 *   is about exactly one subject, it is destroyed with them as well.
 */
export type KeyScope =
  | { readonly kind: "domain" }
  | { readonly kind: "subject"; readonly subject: EncryptionSubject }
  | { readonly kind: "record" | "object"; readonly subject?: EncryptionSubject };

export interface SealInput {
  readonly domain: EncryptionDomain;
  /** The field's stable logical id, never a column's name. */
  readonly field: string;
  readonly recordId: string;
  readonly value: string;
  readonly scope?: KeyScope;
}

export interface OpenInput {
  readonly domain: EncryptionDomain;
  readonly field: string;
  readonly recordId: string;
  readonly envelope: string;
}

export interface LookupInput {
  readonly domain: EncryptionDomain;
  readonly field: string;
  readonly value: string;
}

export type ResealResult =
  /** The value already uses its current key. */
  | { readonly state: "current" }
  | { readonly state: "shredded" }
  | { readonly state: "resealed"; readonly envelope: string };

export type EncryptionStatus =
  | { readonly state: "available" }
  | { readonly state: "unavailable"; readonly reason: EncryptionUnavailableReason };

/** `status`, with the domains whose own key is damaged while the root key is sound. */
export type EncryptionKeyCheck =
  | { readonly state: "available"; readonly damagedDomains: readonly string[] }
  | Extract<EncryptionStatus, { readonly state: "unavailable" }>;

export interface EncryptionService {
  seal(input: SealInput): Promise<string>;
  /** The value, or `SHREDDED` when its key was destroyed. */
  open(input: OpenInput): Promise<Protected<string> | Shredded>;
  /** The same token for the same value in the same field, to find it by equality (ADR 0081 §5). */
  lookupToken(input: LookupInput): Promise<string>;
  /**
   * Seals stored values again under their current keys, where they are under one that no longer
   * encrypts. The plaintext never leaves this process. Results are in the order given.
   */
  reseal(
    values: readonly (OpenInput & { readonly scope?: KeyScope })[],
  ): Promise<readonly ResealResult[]>;
  /**
   * Asks for the keys of a deleted subject, record, or object to be destroyed, **inside the deletion's
   * own transaction**: if that rolls back, nothing happens (ADR 0083 §1). Call `completeDestructions`
   * after it commits.
   */
  requestDestruction(transaction: EncryptionQueryable, request: DestructionRequest): Promise<void>;
  /** Destroys the keys of every deletion that has committed and that no legal hold covers. */
  completeDestructions(): Promise<DestructionPass>;
  /**
   * What a legal hold still keeps when it is placed **in this transaction** (ADR 0168 §3), which holds the
   * hold registry's lock from here to its end: no destruction is decided meanwhile. One answer for each
   * thing, in the order given, and never one for all of them. An answer speaks only of what still exists:
   * `HoldCoverage` says how to read it, and `HoldCheck` what to ask for. Ask for everything in one call.
   *
   * The ledger is read again for every call. Refused while encrypted data is unavailable, because then
   * nobody can tell, and in a transaction that is not `READ COMMITTED`, which would not see a decision
   * made while it waited for the lock.
   */
  holdCoverage(
    transaction: EncryptionQueryable,
    data: readonly HeldData[],
  ): Promise<readonly HoldCoverage[]>;
  /** Whether encrypted data can be read and written now, and if not, why. Never throws. */
  status(): Promise<EncryptionStatus>;
  /** As `status`, and tries every domain's key against its check value (ADR 0081 §3). A damaged one
   * makes its own domain unavailable and no other. Reads nobody's data. Never throws. */
  checkKeys(): Promise<EncryptionKeyCheck>;
}

/** Where failure records go: the API's boundary recorder. */
export interface EncryptionFailureRecorder {
  record(record: { readonly input: ReturnType<typeof encryptionKeysUnavailableRecord> }): void;
}

export interface EncryptionServiceOptions {
  /** Opens the connection key work runs on: never one from a pool (`key-connection.ts`). */
  readonly connect: ConnectEncryptionKeys;
  readonly provider: EncryptionKeyProvider | undefined;
  /** The destroyed-key ledger's file, beside the root key. */
  readonly ledger: LedgerFile | undefined;
  readonly environment: EncryptionEnvironment;
  /** The hold registry's check, once there is one (plan task 47). */
  readonly holds?: HoldCheck;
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

function keyTarget(scope: KeyScope | undefined, recordId: string): KeyTarget {
  if (scope === undefined || scope.kind === "domain") return { purpose: "data" };
  if (scope.subject !== undefined) assertEncryptionSubject(scope.subject);
  if (scope.kind === "subject") return { purpose: "subject", subject: scope.subject };
  return { purpose: scope.kind, recordId, subject: scope.subject };
}

/** The keyring a service works with, for the host commands that rotate keys and mend the ledger. */
export function createServiceKeyring(options: EncryptionServiceOptions): Keyring {
  return createKeyring({
    connect: options.connect,
    environment: options.environment,
    holds: options.holds ?? holdsNotRegistered(options.environment),
    ledger: options.ledger,
    onKeysUnavailable: (reason) =>
      options.recorder?.record({ input: encryptionKeysUnavailableRecord(reason) }),
    onLedgerProblem: (finding) => options.recorder?.record({ input: ledgerProblemRecord(finding) }),
    provider: options.provider,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
}

export function createEncryptionService(options: EncryptionServiceOptions): EncryptionService {
  const now = options.now ?? (() => Date.now());
  const keyring = createServiceKeyring(options);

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

  const seal = async (input: SealInput): Promise<string> => {
    const { domain, field, recordId } = input;
    assertEncryptionField(field);
    assertEncryptionRecordId(recordId);
    const target = keyTarget(input.scope, recordId);
    const value = sealableValue(input.value);
    return keyring.encrypt(domain, target, ({ id, key }) =>
      sealEnvelope(key, id, { field, owner: domain.owner, recordId }, value),
    );
  };

  const open = async (input: OpenInput): Promise<Protected<string> | Shredded> => {
    const { domain, field, recordId } = input;
    assertEncryptionField(field);
    assertEncryptionRecordId(recordId);
    try {
      const envelope = parseEnvelope(input.envelope);
      const found = await keyring.decryptingKey(domain, envelope.keyRef);
      if (found === undefined) {
        throw new EncryptionError("INTEGRITY_FAILURE");
      }
      if ("destroyed" in found) return SHREDDED;
      return new Protected(
        openEnvelope(found.key, envelope, { field, owner: domain.owner, recordId }),
      );
    } catch (error) {
      if (isEncryptionError(error, "INTEGRITY_FAILURE")) {
        countIntegrityFailure(domain);
      }
      throw error;
    }
  };

  return Object.freeze({
    seal,
    open,

    async lookupToken(input: LookupInput): Promise<string> {
      const { domain, field } = input;
      assertEncryptionField(field);
      const normalized = normalizeLookupValue(input.value);
      const { id, key } = await keyring.lookupKey(domain, field);
      return lookupToken(key, id, { field, owner: domain.owner }, normalized);
    },

    async reseal(
      values: readonly (OpenInput & { readonly scope?: KeyScope })[],
    ): Promise<readonly ResealResult[]> {
      if (values.length === 0) return [];
      const keyRefs = values.map((value) => parseEnvelope(value.envelope).keyRef);
      const states = await keyring.keyStates([...new Set(keyRefs)]);
      // Uses reserved before a rotation are uses of the old key. Forgotten only now, because a block
      // that was being reserved meanwhile may be one of them too.
      keyring.forgetReservations();
      return Promise.all(
        values.map(async (value, index): Promise<ResealResult> => {
          if (states.get(keyRefs[index] as string) === "active") return { state: "current" };
          const opened = await open(value);
          return opened instanceof Protected
            ? {
                envelope: await seal({ ...value, value: opened.reveal() }),
                state: "resealed",
              }
            : { state: "shredded" };
        }),
      );
    },

    requestDestruction: keyring.requestDestruction,
    completeDestructions: keyring.completeDestructions,
    holdCoverage: keyring.holdCoverage,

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
