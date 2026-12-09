import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { SecurityAuditError } from "./errors.js";
import {
  classifySecurityAuditGap,
  type SecurityAuditGapClassification,
  type SecurityAuditGapEvidence,
} from "./restore-classification.js";
import { securityAuditRestoreAnchorLink } from "./verify.js";
import { appendSecurityAuditRecordWith } from "./writer.js";

/**
 * The audit's mutating operator commands (ADR 0080 §6 and §10; plan task 12). Each writes exactly one
 * audit record, as the operator, in its own transaction, and changes nothing else.
 *
 * **What authorizes these.** Shell access to the host and its runtime credential, nothing more:
 * Stage 2 has no authenticated operator identity for host commands. So each is explicit (the record
 * acknowledged is named, never inferred), needs an operator label, and records the label and the
 * operating-system user as given, unverified (ADR 0080 §2), exactly as `pnpm events:*` does.
 */

export interface SecurityAuditOperator {
  readonly label: string;
  readonly systemUser?: string | undefined;
}

export const SECURITY_AUDIT_GAP_REASONS = Object.freeze([
  "restored-from-backup",
  "investigated",
  "other",
] as const);
export type SecurityAuditGapReason = (typeof SECURITY_AUDIT_GAP_REASONS)[number];

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  let destroy = false;
  try {
    await client.query("BEGIN");
    try {
      const value = await work(client);
      if ((await client.query("COMMIT")).command !== "COMMIT") {
        throw new SecurityAuditError("SECURITY_AUDIT_APPEND_FAILED");
      }
      return value;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {
        destroy = true;
      });
      throw error;
    }
  } catch (error) {
    if (error instanceof SecurityAuditError) {
      throw error;
    }
    destroy = true;
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  } finally {
    client.release(destroy);
  }
}

/**
 * `pnpm audit:acknowledge-gap`: records `audit.gap.acknowledge` for one `audit.restore.detected`
 * record, named by its id, with a reason **code** (free text waits for sealed justifications, ADR 0081
 * task 52). Each run records its own acknowledgement: no earlier row, forged or not, can take its
 * place, and the host's marker names exactly this one.
 *
 * Acknowledging **changes no evidence**: the restore record stays, retained checkpoint files stay,
 * and `pnpm audit:verify` keeps reporting the missing range as *problem found*. It is the operator's
 * statement that they know, which lets the audit worker resume checkpoints from the database's head
 * and turns Doctor's failure into a warning.
 */
export async function acknowledgeSecurityAuditGap(
  pool: Pool,
  input: {
    readonly recordId: string;
    readonly reason: SecurityAuditGapReason;
    readonly operator: SecurityAuditOperator;
    /**
     * The host's anchors and trusted keys, and any given. The gap is classified against them for
     * every reason (ADR 0102 §15, slice S8a). `restored-from-backup` asserts an expected truncation,
     * so it is refused unless they show one; without them, it is refused.
     */
    readonly evidence?: SecurityAuditGapEvidence;
    /**
     * Runs inside the transaction, after the acknowledgement is appended and before it commits: the
     * caller records the classification on the host here. If it throws, nothing is recorded, so a
     * classification found, a disagreement above all, can never go unrecorded while the
     * acknowledgement stands.
     */
    readonly beforeCommit?: (acknowledgement: {
      readonly acknowledgementId: string;
      readonly classification: SecurityAuditGapClassification | null;
    }) => Promise<void>;
  },
): Promise<{
  readonly acknowledgementId: string;
  readonly anchorSeq: number | null;
  /** The gap's classification, which the caller records on the host beside its marker. Null for a
   * gap that names no anchor. */
  readonly classification: SecurityAuditGapClassification | null;
}> {
  if (!uuidPattern.test(input.recordId) || !SECURITY_AUDIT_GAP_REASONS.includes(input.reason)) {
    throw new SecurityAuditError("SECURITY_AUDIT_RECORD_INVALID");
  }
  return inTransaction(pool, async (client) => {
    const found = await client.query<{
      anchor_seq: string | null;
      database_head: string | null;
      evidence: string | null;
      anchor_at: string | null;
      idempotency_key: string | null;
    }>(
      `SELECT a.metadata ->> 'anchorSeq' AS anchor_seq, a.metadata ->> 'databaseHead' AS database_head,
              a.metadata ->> 'evidence' AS evidence, a.metadata ->> 'anchorAt' AS anchor_at,
              a.idempotency_key
         FROM "ekklesia_core_security_audit" AS a
        WHERE a.id = $1::uuid AND a.action = 'audit.restore.detected'
          AND a.outcome = 'succeeded' AND a.source = 'core'`,
      [input.recordId],
    );
    const row = found.rows[0];
    if (row === undefined) {
      throw new SecurityAuditError("SECURITY_AUDIT_GAP_NOT_FOUND");
    }
    const number = (value: string | null) =>
      value !== null && /^[0-9]{1,15}$/u.test(value) ? Number(value) : null;
    const anchorSeq = number(row.anchor_seq);
    // Classified in this transaction, before anything is written, against what it acknowledges.
    const classification =
      row.evidence === "anchor"
        ? await classifySecurityAuditGap(
            client,
            {
              anchorSeq,
              anchorAt: row.anchor_at,
              anchorLink: securityAuditRestoreAnchorLink(row.idempotency_key),
              databaseHead: number(row.database_head),
              evidence: row.evidence,
            },
            input.evidence,
          )
        : null;
    if (
      input.reason === "restored-from-backup" &&
      classification !== null &&
      "reasons" in classification
    ) {
      throw new SecurityAuditError("SECURITY_AUDIT_GAP_DISAGREES", classification.reasons);
    }
    const acknowledgementId = await appendSecurityAuditRecordWith(client, {
      action: "audit.gap.acknowledge",
      actor: { kind: "operator" },
      authority: "operator",
      operatorLabel: { label: input.operator.label, systemUser: input.operator.systemUser },
      correlationId: `cli-${randomUUID()}`,
      causedBy: input.recordId,
      metadata: { reason: input.reason, ...(anchorSeq === null ? {} : { anchorSeq }) },
    });
    if (input.beforeCommit !== undefined) {
      try {
        await input.beforeCommit({ acknowledgementId, classification });
      } catch {
        throw new SecurityAuditError("SECURITY_AUDIT_GAP_CLASSIFICATION_UNRECORDED");
      }
    }
    return Object.freeze({ acknowledgementId, anchorSeq, classification });
  });
}

/**
 * `pnpm audit:signing-key -- register`: records `audit.signing-key.register` with the key's
 * fingerprint and public key. **Informational only** (ADR 0080 §6): no verifier trusts a key because
 * this record names it, since anyone who can write the database could write one. Repeating it for the
 * same key is a no-op.
 */
export async function registerSecurityAuditSigningKey(
  pool: Pool,
  input: {
    readonly keyId: string;
    /** The raw 32-byte public key. */
    readonly rawPublicKey: Buffer;
    readonly operator: SecurityAuditOperator;
  },
): Promise<string> {
  if (!/^[0-9a-f]{64}$/u.test(input.keyId) || input.rawPublicKey.length !== 32) {
    throw new SecurityAuditError("SECURITY_AUDIT_RECORD_INVALID");
  }
  return inTransaction(pool, (client) =>
    appendSecurityAuditRecordWith(client, {
      action: "audit.signing-key.register",
      actor: { kind: "operator" },
      authority: "operator",
      operatorLabel: { label: input.operator.label, systemUser: input.operator.systemUser },
      correlationId: `cli-${randomUUID()}`,
      idempotencyKey: `audit.signing-key.register:${input.keyId}`,
      metadata: { keyId: input.keyId, publicKey: input.rawPublicKey.toString("hex") },
    }),
  );
}

/**
 * The transaction lock every marker update holds (PostgreSQL's two-key advisory space, distinct
 * from every other Core lock): two overlapping `audit:suspect-key` runs read, merge and replace the
 * marker one after the other, so neither entry is lost.
 */
export const SECURITY_AUDIT_SUSPECT_KEY_LOCK_NAMESPACE = 1_500_000_014;
export const SECURITY_AUDIT_SUSPECT_KEY_LOCK_KEY = 1;

/**
 * `pnpm audit:suspect-key` (ADR 0080 A8's necessary part, ADR 0102 §15, decision C2; slice S12-2):
 * appends `audit.signing-key.suspect`, the key, *T*, and how much evidence was given and held. The
 * record only says the marker was made: the marker on the audit worker's host, written by
 * `beforeCommit` before the record commits, is what verification applies. If the marker cannot be
 * written, nothing is recorded.
 *
 * The transaction takes the marker's lock first, and holds it until it commits or rolls back:
 * `beforeCommit` reads the marker as it is then, merges its entry, and replaces the file, all under
 * the lock, so a marker update never starts from what another run is about to replace.
 */
export async function recordSecurityAuditSuspectKey(
  pool: Pool,
  input: {
    readonly keyId: string;
    /** *T*, at microsecond precision in UTC. */
    readonly from: string;
    readonly evidence: number;
    readonly held: number;
    readonly operator: SecurityAuditOperator;
    readonly beforeCommit: (recordId: string) => Promise<void>;
  },
): Promise<string> {
  if (
    !/^[0-9a-f]{64}$/u.test(input.keyId) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u.test(input.from)
  ) {
    throw new SecurityAuditError("SECURITY_AUDIT_RECORD_INVALID");
  }
  return inTransaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [
      SECURITY_AUDIT_SUSPECT_KEY_LOCK_NAMESPACE,
      SECURITY_AUDIT_SUSPECT_KEY_LOCK_KEY,
    ]);
    const recordId = await appendSecurityAuditRecordWith(client, {
      action: "audit.signing-key.suspect",
      actor: { kind: "operator" },
      authority: "operator",
      operatorLabel: { label: input.operator.label, systemUser: input.operator.systemUser },
      correlationId: `cli-${randomUUID()}`,
      metadata: {
        keyId: input.keyId,
        from: input.from,
        evidence: input.evidence,
        held: input.held,
      },
    });
    try {
      await input.beforeCommit(recordId);
    } catch {
      throw new SecurityAuditError("SECURITY_AUDIT_SUSPECT_KEY_UNRECORDED");
    }
    return recordId;
  });
}
