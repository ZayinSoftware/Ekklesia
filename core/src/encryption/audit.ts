import type { SecurityAuditRecordInput } from "../audit/writer.js";
import { appendSecurityAuditRecordWith } from "../audit/writer.js";
import { type EncryptionDomain, encryptionDomainName } from "./domains.js";
import type { EncryptionUnavailableReason } from "./errors.js";
import type { StoredKeyIdentity } from "./key-wrapping.js";
import type { EncryptionQueryable } from "./store.js";

/**
 * Platform encryption's audit records (ADR 0081 §10). A key's creation or rotation is recorded in the
 * transaction that makes it, so an unrecorded key never exists. The two failures have nothing to
 * commit with, so they are boundary records (`audit/boundary.ts`), written after the call that met them.
 */
function keyRecord(
  action: "encryption.key.create" | "encryption.key.rotate",
  domain: EncryptionDomain,
  key: Pick<StoredKeyIdentity, "id" | "purpose" | "version">,
): SecurityAuditRecordInput {
  return {
    action,
    actor: { kind: "system" },
    metadata: {
      dataClass: domain.dataClass,
      domain: encryptionDomainName(domain),
      keyId: key.id,
      purpose: key.purpose,
      version: key.version,
    },
  };
}

export async function recordEncryptionKeyCreated(
  transaction: EncryptionQueryable,
  domain: EncryptionDomain,
  key: Pick<StoredKeyIdentity, "id" | "purpose" | "version">,
): Promise<void> {
  await appendSecurityAuditRecordWith(transaction, keyRecord("encryption.key.create", domain, key));
}

export async function recordEncryptionKeyRotated(
  transaction: EncryptionQueryable,
  domain: EncryptionDomain,
  key: Pick<StoredKeyIdentity, "id" | "purpose" | "version">,
): Promise<void> {
  await appendSecurityAuditRecordWith(transaction, keyRecord("encryption.key.rotate", domain, key));
}

export function encryptionKeysUnavailableRecord(
  reason: EncryptionUnavailableReason,
): SecurityAuditRecordInput {
  return {
    action: "encryption.key.unavailable",
    actor: { kind: "system" },
    outcome: "failed",
    reasonCode: reason,
  };
}

export function encryptionIntegrityFailureRecord(
  domain: EncryptionDomain,
  failures: number,
): SecurityAuditRecordInput {
  return {
    action: "encryption.integrity.failure",
    actor: { kind: "system" },
    metadata: { domain: encryptionDomainName(domain), failures },
    outcome: "failed",
    reasonCode: "repeated",
  };
}
