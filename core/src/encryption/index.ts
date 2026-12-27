/**
 * Platform encryption (ADR 0081): the cryptographic core of plan task 50. Built, tested, and dormant:
 * no production installation can activate it in this release, and nothing encrypts with it yet.
 *
 * `root-key.ts`, which creates the root key, is deliberately not exported: only its host command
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
export { diagnoseEncryption, type EncryptionDiagnosis, type RootKeyFinding } from "./diagnosis.js";
export {
  coreEncryptionDomain,
  ENCRYPTED_DATA_CLASSES,
  type EncryptedDataClass,
  type EncryptionDomain,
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
export type { ConnectEncryptionKeys, EncryptionKeyClient } from "./key-connection.js";
export { createLocalKeyProvider, localKeyProviderFor } from "./local-provider.js";
export { guardLogStream, redactEnvelopes } from "./log-redaction.js";
export { PROTECTED_PLACEHOLDER, Protected } from "./protected.js";
export type { EncryptionKeyProvider, RootKeyVersion } from "./provider.js";
export {
  ENCRYPTION_KEY_DIRECTORY_ENV,
  EncryptionKeyFileError,
  type EncryptionKeyFileErrorCode,
} from "./root-key-file.js";
export {
  ekklesiaCoreEncryptionSetup,
  ekklesiaCoreKey,
  encryptionSchema,
} from "./schema.js";
export {
  createEncryptionService,
  type EncryptionFailureRecorder,
  type EncryptionKeyCheck,
  type EncryptionService,
  type EncryptionServiceOptions,
  type EncryptionStatus,
  type OpenInput,
  SEALED_VALUE_MAX_BYTES,
  type SealInput,
} from "./service.js";
