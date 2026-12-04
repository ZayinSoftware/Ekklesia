import { randomUUID } from "node:crypto";
import type { SecurityAuditVerification } from "./verify.js";
import { appendSecurityAuditRecordWith, type SecurityAuditQueryable } from "./writer.js";

/**
 * The `audit.verify.failed` record of a verification that failed (ADR 0080 §6), action version 3.
 *
 * Version 1 held only the chain's counts, so it could say nothing about a verification that failed
 * for another reason, and none was written for one (#209). Version 2 adds why: how many protections
 * are changed, whether a restore onto another cluster was detected, and how many frozen
 * authorization-audit rows were never imported. Version 3 adds the links checkpoints and anchors show
 * rewritten or truncated (plan task 12). Counts and a boolean only, as §2 requires: never a record's
 * content, and never a name.
 */
export interface SecurityAuditVerificationFailureMetadata {
  readonly altered: number;
  readonly missing: number;
  readonly removedOrReordered: number;
  readonly protectionProblems: number;
  readonly restoreDetected: boolean;
  readonly legacyNotImported: number;
  readonly rewritten: number;
  readonly truncated: number;
  readonly firstSeq?: number;
}

export function securityAuditVerificationFailureMetadata(
  result: SecurityAuditVerification,
): SecurityAuditVerificationFailureMetadata {
  const first = result.findings[0]?.fromSeq;
  return {
    altered: result.counts.altered,
    missing: result.counts.missing,
    removedOrReordered: result.counts["removed-or-reordered"],
    protectionProblems: result.integrity.problems.length,
    restoreDetected: result.restoreDetected,
    legacyNotImported: result.legacyNotImported,
    rewritten: result.counts.rewritten,
    truncated: result.counts.truncated,
    ...(first === undefined || !/^[0-9]{1,15}$/u.test(first) ? {} : { firstSeq: Number(first) }),
  };
}

interface TransactionClient extends SecurityAuditQueryable {
  release(): void;
}

/**
 * Writes that record, in its own transaction. The caller decides that the verification failed.
 *
 * Best effort by nature: a changed protection or a detected restore can be the very thing that makes
 * an append fail. It then throws, and the caller reports that nothing was recorded.
 */
export async function recordSecurityAuditVerificationFailure(
  pool: { connect(): Promise<TransactionClient> },
  result: SecurityAuditVerification,
  operator: { readonly systemUser?: string | undefined } = {},
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const id = await appendSecurityAuditRecordWith(client, {
      action: "audit.verify.failed",
      actor: { kind: "operator" },
      correlationId: `cli-${randomUUID()}`,
      authority: "operator",
      operatorLabel: { systemUser: operator.systemUser },
      metadata: { ...securityAuditVerificationFailureMetadata(result) },
    });
    await client.query("COMMIT");
    return id;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
