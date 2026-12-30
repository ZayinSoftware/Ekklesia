import type { SecurityAuditOperator } from "../audit/operations.js";
import type { SecurityAuditRecordInput } from "../audit/writer.js";
import { appendSecurityAuditRecordWith } from "../audit/writer.js";
import { type EncryptionDomain, encryptionDomainName } from "./domains.js";
import type { EncryptionUnavailableReason } from "./errors.js";
import type { StoredKeyIdentity } from "./key-wrapping.js";
import type { LedgerHead, LedgerKeyEntry } from "./ledger-format.js";
import type { LedgerCopy, LedgerFinding, LedgerProblem } from "./ledger-reconcile.js";
import type { EncryptionQueryable } from "./store.js";

/**
 * Platform encryption's audit records (ADR 0081 §10). What changes a key is recorded in the
 * transaction that changes it, so an unrecorded change never exists. A failure has nothing to commit
 * with, so it is a boundary record (`audit/boundary.ts`), written after the call that met it.
 *
 * Keys of subjects, records, and objects are recorded when they are destroyed, and not when they are
 * made or replaced: every person and record has one, whose own creation is what there is to know.
 */

/** Who asked: Core itself, or an operator at the host. */
export type EncryptionActor = SecurityAuditOperator | undefined;

function actorFields(
  operator: EncryptionActor,
): Pick<SecurityAuditRecordInput, "actor" | "authority" | "operatorLabel"> {
  return operator === undefined
    ? { actor: { kind: "system" } }
    : {
        actor: { kind: "operator" },
        authority: "operator",
        operatorLabel: { label: operator.label, systemUser: operator.systemUser },
      };
}

function domainFields(domain: EncryptionDomain) {
  return { dataClass: domain.dataClass, domain: encryptionDomainName(domain) };
}

async function recordKey(
  transaction: EncryptionQueryable,
  action: "encryption.key.create" | "encryption.key.rotate",
  domain: EncryptionDomain,
  key: Pick<StoredKeyIdentity, "id" | "purpose" | "version">,
  operator: EncryptionActor,
): Promise<void> {
  await appendSecurityAuditRecordWith(transaction, {
    action,
    ...actorFields(operator),
    metadata: {
      ...domainFields(domain),
      keyId: key.id,
      purpose: key.purpose,
      version: key.version,
    },
  });
}

export async function recordEncryptionKeyCreated(
  transaction: EncryptionQueryable,
  domain: EncryptionDomain,
  key: Pick<StoredKeyIdentity, "id" | "purpose" | "version">,
): Promise<void> {
  await recordKey(transaction, "encryption.key.create", domain, key, undefined);
}

export async function recordEncryptionKeyRotated(
  transaction: EncryptionQueryable,
  domain: EncryptionDomain,
  key: Pick<StoredKeyIdentity, "id" | "purpose" | "version">,
  operator?: EncryptionActor,
): Promise<void> {
  await recordKey(transaction, "encryption.key.rotate", domain, key, operator);
}

/** One destroyed key, with its whole ledger entry: the audit is one of the ledger's copies (§9). */
export async function recordEncryptionKeyDestroyed(
  transaction: EncryptionQueryable,
  entry: LedgerKeyEntry,
): Promise<void> {
  await appendSecurityAuditRecordWith(transaction, {
    action: "encryption.key.destroy",
    actor: { kind: "system" },
    metadata: {
      chainHead: entry.hash,
      dataClass: entry.dataClass,
      destroyedAt: entry.at,
      domain: `${entry.owner}:${entry.domain}`,
      holdCheck: "no-hold",
      keyId: entry.keyId,
      previousHead: entry.previous,
      purpose: entry.purpose,
      seal: entry.seal,
      sequence: entry.seq,
    },
  });
}

/** The copies of the ledger were made to match, or keys a restore had brought back were erased. */
export async function recordLedgerReconciled(
  transaction: EncryptionQueryable,
  result: {
    readonly head: LedgerHead;
    readonly fileRepaired: boolean;
    readonly databaseRepaired: boolean;
    readonly keysErased: number;
  },
): Promise<void> {
  await appendSecurityAuditRecordWith(transaction, {
    action: "encryption.ledger.reconcile",
    actor: { kind: "system" },
    metadata: {
      chainHead: result.head.hash,
      databaseRepaired: result.databaseRepaired,
      fileRepaired: result.fileRepaired,
      keysErased: result.keysErased,
      sequence: result.head.seq,
    },
  });
}

/** A copy of the ledger held an entry this installation did not write, and what followed it was left
 * out (ADR 0168 §2). */
export async function recordLedgerAltered(
  transaction: EncryptionQueryable,
  copy: LedgerCopy["name"],
  head: LedgerHead,
): Promise<void> {
  await appendSecurityAuditRecordWith(transaction, {
    ...ledgerAlteredRecord(copy, head.seq),
  });
}

/** An operator accepted that part of the ledger is lost, or which of two copies goes on. */
export async function recordLedgerGapAccepted(
  transaction: EncryptionQueryable,
  accepted: {
    readonly problem: LedgerProblem;
    /** The last entry known before the gap, and the last one missing, when that is known. */
    readonly before: LedgerHead;
    readonly missingThrough: LedgerHead | undefined;
    readonly head: LedgerHead;
  },
  operator: SecurityAuditOperator,
): Promise<void> {
  await appendSecurityAuditRecordWith(transaction, {
    action: "encryption.ledger.gap-accepted",
    ...actorFields(operator),
    metadata: {
      chainHead: accepted.head.hash,
      problem: accepted.problem,
      sequence: accepted.head.seq,
      sequenceBefore: accepted.before.seq,
      ...(accepted.missingThrough === undefined
        ? {}
        : { missingThrough: accepted.missingThrough.seq }),
    },
  });
}

export async function recordReencryption(
  transaction: EncryptionQueryable,
  action: "encryption.reencrypt.start" | "encryption.reencrypt.complete",
  job: {
    readonly id: string;
    readonly domain: EncryptionDomain;
    readonly field: string;
    readonly examined: number;
    readonly reencrypted: number;
  },
): Promise<void> {
  await appendSecurityAuditRecordWith(transaction, {
    action,
    actor: { kind: "system" },
    metadata: {
      ...domainFields(job.domain),
      field: job.field,
      jobId: job.id,
      ...(action === "encryption.reencrypt.complete"
        ? { examined: job.examined, reencrypted: job.reencrypted }
        : {}),
    },
  });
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

function ledgerAlteredRecord(copy: LedgerCopy["name"], sequence: number): SecurityAuditRecordInput {
  return {
    action: "encryption.ledger.altered",
    actor: { kind: "system" },
    metadata: { copy, sequence },
    outcome: "failed",
    reasonCode: "ledger-altered",
  };
}

/** The ledger cannot be trusted, so encrypted data is unavailable. Critical, like every failure here:
 * a rollback and a missing ledger under one action, a fork and an altered copy under their own (§10). */
export function ledgerProblemRecord(
  finding: Pick<LedgerFinding, "chain" | "missingThrough"> & { readonly problem: LedgerProblem },
): SecurityAuditRecordInput {
  if (finding.problem === "altered") {
    return ledgerAlteredRecord("primary", finding.chain.at(-1)?.seq ?? 0);
  }
  return {
    action: finding.problem === "forked" ? "encryption.ledger.fork" : "encryption.ledger.rollback",
    actor: { kind: "system" },
    metadata: {
      sequence: finding.chain.at(-1)?.seq ?? 0,
      ...(finding.missingThrough === undefined
        ? {}
        : { missingThrough: finding.missingThrough.seq }),
    },
    outcome: "failed",
    reasonCode: `ledger-${finding.problem}`,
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
