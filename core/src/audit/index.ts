/**
 * Core's security audit store, writer, sealer, checkpointer, and verifier (ADR 0080; Stage 2
 * implementation plan, tasks 8 and 12). The signing key's loader (`./signing-key.ts`) is deliberately
 * **not** exported here: only the audit worker and the audit CLIs import it, never the API (#197).
 *
 * `@ekklesia/core` is private: this subpath is for Core's own executables (`apps/api`, the CLIs),
 * never a module. No module API reaches the audit in this version (ADR 0080 §11), and the shared
 * snapshot reader the sealer is built on stays unexported (`core/src/events/`).
 */
export {
  anySecurityAuditActionDefinition,
  CORE_SECURITY_AUDIT_ACTIONS,
  type CoreSecurityAuditAction,
  SECURITY_AUDIT_ACTOR_KINDS,
  SECURITY_AUDIT_AUTHORITIES,
  SECURITY_AUDIT_CATEGORIES,
  SECURITY_AUDIT_OUTCOMES,
  SECURITY_AUDIT_RETENTION_CLASSES,
  SECURITY_AUDIT_TARGET_KINDS,
  type SecurityAuditActionDefinition,
  type SecurityAuditMetadataField,
  type SecurityAuditMetadataOptionality,
  TABLE_SECURITY_AUDIT_ACTIONS,
} from "./actions.js";
export {
  describeSecurityAuditAnchorIndependence,
  type SecurityAuditAnchor,
  type SecurityAuditAnchorFindings,
  type SecurityAuditAnchorKind,
  type SecurityAuditAnchorReport,
  type SecurityAuditChainReport,
  SecurityAuditChainVerifier,
  type SecurityAuditTrustedKey,
  securityAuditAnchorIndependence,
} from "./assurance.js";
export {
  type BoundaryRecord,
  createSecurityAuditBoundaryRecorder,
  type SecurityAuditBoundaryRecorder,
  type SecurityAuditBoundaryRecorderOptions,
} from "./boundary.js";
export {
  canonicalJson,
  canonicalSecurityAuditRecord,
  SECURITY_AUDIT_CHAIN_VERSION,
  type StoredSecurityAuditRecord,
  securityAuditGenesisHash,
  securityAuditLinkHash,
  securityAuditRecordHash,
} from "./canonical.js";
export {
  formatSecurityAuditCheckpointTime,
  parseSecurityAuditAnchorFile,
  type SecurityAuditAnchorFile,
  type SecurityAuditCheckpoint,
  securityAuditSigningKeyId,
  serializeSecurityAuditAnchorFile,
  signSecurityAuditCheckpoint,
  verifySecurityAuditCheckpointSignature,
} from "./checkpoint-format.js";
export {
  type SecurityAuditCheckpointer,
  type SecurityAuditCheckpointerOptions,
  type SecurityAuditCheckpointPass,
  startSecurityAuditCheckpointer,
} from "./checkpointer.js";
export { clientKindOf, clientNetworkOf } from "./client.js";
export {
  readSecurityAuditDiagnosis,
  type SecurityAuditDiagnosis,
} from "./diagnosis.js";
export { isSecurityAuditError, SecurityAuditError, type SecurityAuditErrorCode } from "./errors.js";
export {
  readSecurityAuditHostEvidence,
  type SecurityAuditHostEvidence,
} from "./host-evidence.js";
export {
  checkSecurityAuditIntegrity,
  describeSecurityAuditIntegrityProblem,
  EVENT_LOG_FUNCTIONS,
  EVENT_LOG_TABLES,
  EXPECTED_EVENT_LOG_FUNCTIONS,
  EXPECTED_EVENT_LOG_TRIGGERS,
  EXPECTED_MODULE_FUNCTIONS,
  EXPECTED_SECURITY_AUDIT_FUNCTIONS,
  EXPECTED_SECURITY_AUDIT_TRIGGERS,
  type ExpectedSecurityAuditFunction,
  type ExpectedSecurityAuditTrigger,
  isEventLogIntegrityProblem,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
  SECURITY_AUDIT_FUNCTIONS,
  SECURITY_AUDIT_INTEGRITY_EXPECTATIONS,
  SECURITY_AUDIT_PROTECTED_TABLES,
  SECURITY_AUDIT_TRANSACTION_SETTINGS,
  type SecurityAuditIntegrity,
  type SecurityAuditIntegrityExpectations,
  type SecurityAuditIntegrityProblem,
  securityAuditTriggerType,
  summarizeSecurityAuditIntegrityProblem,
} from "./integrity.js";
export {
  acknowledgeSecurityAuditGap,
  recordSecurityAuditSuspectKey,
  registerSecurityAuditSigningKey,
} from "./operations.js";
export {
  classifySecurityAuditRestore,
  formatSecurityAuditRestoreCheck,
  type SecurityAuditBranchEvidence,
  type SecurityAuditRestoreCheck,
  type SecurityAuditRestoreCheckResult,
  type SecurityAuditRestoreCheckState,
  securityAuditAbandonedBranches,
} from "./restore-check.js";
export {
  classifySecurityAuditGap,
  readSecurityAuditRecordedRestores,
  type SecurityAuditGapAnchorCheckpoint,
  type SecurityAuditGapClassification,
  type SecurityAuditGapEvidence,
  type SecurityAuditGapExpectedTruncation,
  type SecurityAuditGapFacts,
  type SecurityAuditRecordedRestore,
  securityAuditCheckpointIsGapAnchor,
  securityAuditFindingIsExpectedTruncation,
  securityAuditGapDisagreements,
} from "./restore-classification.js";
export {
  type SecurityAuditSealer,
  type SecurityAuditSealerOptions,
  type SecurityAuditSealPass,
  startSecurityAuditSealer,
} from "./sealer.js";
export {
  SECURITY_AUDIT_FINDINGS_LISTED,
  type SecurityAuditAssurance,
  type SecurityAuditFinding,
  type SecurityAuditFindingKind,
  type SecurityAuditRestoreGap,
  type SecurityAuditVerification,
  type SecurityAuditVerificationEvidence,
  verifySecurityAudit,
} from "./verify.js";
export {
  recordSecurityAuditVerificationFailure,
  type SecurityAuditVerificationFailureMetadata,
  securityAuditVerificationFailureMetadata,
} from "./verify-failure.js";
export {
  appendSecurityAuditRecord,
  appendSecurityAuditRecordWith,
  buildSecurityAuditEnvelope,
  recordableScope,
  SECURITY_AUDIT_TEXT_MAX_LENGTH,
  type SecurityAuditActor,
  type SecurityAuditRecordInput,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "./writer.js";
