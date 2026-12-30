/**
 * Platform encryption (ADR 0081): the cryptographic core of plan task 50, and the keys, rotation, and
 * destruction of task 51. Built, tested, and dormant: no production installation can activate it in
 * this release, and nothing encrypts with it yet.
 *
 * `root-key.ts`, which creates and rotates the root key, is deliberately not exported: only its host command
 * imports it.
 */
export {
  type EncryptionActivation,
  type EncryptionEnvironment,
  type EncryptionSetup,
  encryptionActivationFor,
  NO_ENCRYPTION_SETUP,
  RECOVERY_KIT_COPIES_REQUIRED,
} from "./activation.js";
export { type KeyDestructionWorker, startKeyDestructionWorker } from "./destruction-worker.js";
export type { DestructionPass, DestructionRequest } from "./destruction.js";
export {
  diagnoseEncryption,
  type EncryptionDiagnosis,
  type LedgerDiagnosis,
  NOTHING_ENCRYPTED,
  type RootKeyFinding,
} from "./diagnosis.js";
export {
  coreEncryptionDomain,
  ENCRYPTED_DATA_CLASSES,
  type EncryptedDataClass,
  type EncryptionDomain,
  type EncryptionSubject,
  encryptionDomainName,
  moduleEncryptionDomain,
} from "./domains.js";
export { ENVELOPE_PREFIX, isEnvelope } from "./envelope.js";
export {
  ENCRYPTION_UNAVAILABLE_REASONS,
  EncryptionError,
  type EncryptionErrorCode,
  type EncryptionUnavailableReason,
  isEncryptionError,
} from "./errors.js";
export type { HeldData, HoldCheck } from "./holds.js";
export type { ConnectEncryptionKeys, EncryptionKeyClient } from "./key-connection.js";
export type { LedgerFile } from "./ledger-file.js";
export type { DestructionTarget, HoldCoverage } from "./ledger-store.js";
export { createLocalKeyProvider, ledgerFileFor, localKeyProviderFor } from "./local-provider.js";
export { LOOKUP_TOKEN_PREFIX } from "./lookup.js";
export { guardLogStream, redactEnvelopes } from "./log-redaction.js";
export { PROTECTED_PLACEHOLDER, Protected, SHREDDED, type Shredded } from "./protected.js";
export type { EncryptionKeyProvider, RootKeyVersion } from "./provider.js";
export {
  type ReencryptionOptions,
  type ReencryptionProgress,
  type ReencryptionSource,
  runReencryption,
  type StoredEnvelope,
} from "./reencryption.js";
export {
  ENCRYPTION_KEY_DIRECTORY_ENV,
  EncryptionKeyFileError,
  type EncryptionKeyFileErrorCode,
} from "./root-key-file.js";
export {
  ekklesiaCoreDestroyedKey,
  ekklesiaCoreEncryptionSetup,
  ekklesiaCoreKey,
  ekklesiaCoreKeyDestruction,
  ekklesiaCoreReencryptionJob,
  encryptionSchema,
} from "./schema.js";
export {
  createEncryptionService,
  type EncryptionFailureRecorder,
  type EncryptionKeyCheck,
  type EncryptionService,
  type EncryptionServiceOptions,
  type EncryptionStatus,
  type KeyScope,
  type LookupInput,
  type OpenInput,
  type ResealResult,
  SEALED_VALUE_MAX_BYTES,
  type SealInput,
} from "./service.js";
