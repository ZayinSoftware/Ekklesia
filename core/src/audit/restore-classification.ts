import type { PoolClient } from "pg";
import type { SecurityAuditAnchor, SecurityAuditTrustedKey } from "./assurance.js";
import { verifySecurityAuditCheckpointSignature } from "./checkpoint-format.js";
import { securityAuditRestoreAnchorLink } from "./verify.js";

/**
 * ADR 0102 §15's classification of a restore's anchor evidence (slice S8a): an **expected
 * truncation**, which an acknowledgement covers, or a **disagreement**, which no acknowledgement
 * resolves.
 *
 * Decided by **position**, never by the verifier's finding kind. After a restore, new links reuse
 * the lost sequence numbers: a lost checkpoint reads `truncated` at first, and `rewritten` once the
 * chain grows past it. What tells the two apart is the database's head when the restore was found,
 * which the `audit.restore.detected` record holds (`databaseHead`):
 * - a finding **after** that head is the range the restore lost: the expected truncation;
 * - a finding **at or before** it is a link the restored database already had, which the anchor saw
 *   differently: the restored history is not the history the anchor saw.
 *
 * Links written between the restore and the worker's first pass count as at or before the recorded
 * head. A lost checkpoint among them therefore reads as a disagreement: the rule fails closed. With no
 * recorded head, nothing can be classified, and the evidence counts as a disagreement too.
 */
export function securityAuditFindingIsExpectedTruncation(
  fromSeq: string,
  databaseHead: number | null,
): boolean {
  return databaseHead !== null && /^[0-9]{1,19}$/u.test(fromSeq)
    ? BigInt(fromSeq) > BigInt(databaseHead)
    : false;
}

/** What an acknowledgement needs to compare the gap's anchor. */
export interface SecurityAuditGapEvidence {
  /** The host's anchors (`readSecurityAuditHostEvidence`), and any given (`--anchors`). */
  readonly anchors: readonly SecurityAuditAnchor[];
  readonly trustedKeys: readonly SecurityAuditTrustedKey[];
}

/** The parts of an `audit.restore.detected` record the classification reads. */
export interface SecurityAuditGapFacts {
  readonly evidence: string | null;
  readonly anchorSeq: number | null;
  /** When the anchor's newest checkpoint was made. */
  readonly anchorAt: string | null;
  /** The first 16 hex digits of its link hash (the record's idempotency key). With `anchorSeq` and
   * `anchorAt`, it names that checkpoint exactly: links written after a restore reuse sequence
   * numbers, so a later file can end at the same one. */
  readonly anchorLink: string | null;
  readonly databaseHead: number | null;
}

/** The checkpoint a restore record names as its anchor's newest. */
export interface SecurityAuditGapAnchorCheckpoint {
  readonly seq: string;
  readonly at: string;
  readonly linkHash: string;
}

/** Whether `checkpoint` is the anchor checkpoint the record names: sequence, time and link hash. */
export function securityAuditCheckpointIsGapAnchor(
  checkpoint: { readonly seq: string; readonly at: string; readonly linkHash: string } | undefined,
  gap: Pick<SecurityAuditGapFacts, "anchorSeq" | "anchorAt" | "anchorLink">,
): boolean {
  return (
    checkpoint !== undefined &&
    gap.anchorSeq !== null &&
    gap.anchorAt !== null &&
    gap.anchorLink !== null &&
    checkpoint.seq === String(gap.anchorSeq) &&
    checkpoint.at === gap.anchorAt &&
    checkpoint.linkHash.slice(0, 16) === gap.anchorLink
  );
}

/** An expected truncation: `matches`, or `no-overlap`, which verifies no matching history. */
export interface SecurityAuditGapExpectedTruncation<Result extends "matches" | "no-overlap"> {
  readonly result: Result;
  readonly anchor: SecurityAuditGapAnchorCheckpoint;
  readonly databaseHead: number;
  readonly compared: number;
  readonly comparedThrough: string | null;
}

/**
 * The classification of a restore gap's anchor (ADR 0102 §15, slice S8a):
 * - `matches`: every checkpoint the anchor holds at or before the recorded head matches the
 *   database, and at least one was compared. The expected truncation, with matching history verified
 *   through `comparedThrough`;
 * - `no-overlap`: the anchor holds nothing at or before the head (a restore that lost more
 *   checkpoints than the file keeps). **No disagreement was observed, and no matching history was
 *   verified either**: it is the expected truncation by the positional rule, never proof that the
 *   history matches;
 * - `disagrees`: a checkpoint at or before the head differs, the file belongs to another
 *   installation, or a signature fails against a trusted key;
 * - `unclassifiable`: the record names no head or anchor, no evidence was given, or no file given or
 *   on this host is the anchor the record names.
 */
export type SecurityAuditGapClassification =
  | SecurityAuditGapExpectedTruncation<"matches">
  | SecurityAuditGapExpectedTruncation<"no-overlap">
  | {
      readonly result: "disagrees";
      readonly anchor: SecurityAuditGapAnchorCheckpoint;
      readonly databaseHead: number;
      readonly reasons: readonly string[];
    }
  | { readonly result: "unclassifiable"; readonly reasons: readonly string[] };

/**
 * Classifies a restore gap by comparing its own anchor with the database's links at or before the
 * recorded head, and checking each signature against the trusted keys. The gap's own anchor is the
 * checkpoint file, the host's or one given, whose newest checkpoint is the one the record names.
 * Reasons are fixed sentences: anchor labels are file names Ekklesia made or sanitized, and numbers.
 *
 * It reads only the audit's link and installation tables, which the audit service's sealer role may
 * read (ADR 0084 P4). A gap the re-baseline recorded after a restore onto another cluster
 * (`evidence: cluster`) names no anchor and is not classified here: it establishes nothing about
 * anchor integrity, and its anchors are compared when the worker, or `pnpm audit:verify` with them,
 * records them as gaps of their own.
 */
export async function classifySecurityAuditGap(
  client: Pick<PoolClient, "query">,
  gap: SecurityAuditGapFacts,
  evidence: SecurityAuditGapEvidence | undefined,
): Promise<SecurityAuditGapClassification> {
  const unclassifiable = (reason: string): SecurityAuditGapClassification =>
    Object.freeze({ result: "unclassifiable", reasons: Object.freeze([reason]) });
  if (gap.evidence !== "anchor") {
    return unclassifiable("The restore record names no anchor, so there is nothing to classify.");
  }
  if (
    gap.databaseHead === null ||
    gap.anchorSeq === null ||
    gap.anchorAt === null ||
    gap.anchorLink === null
  ) {
    return unclassifiable(
      "The restore record names no database head or anchor, so its evidence cannot be classified.",
    );
  }
  if (evidence === undefined) {
    return unclassifiable(
      "No host evidence was read, so the gap's anchor cannot be compared with the database.",
    );
  }
  const own = evidence.anchors.filter((anchor) =>
    securityAuditCheckpointIsGapAnchor(anchor.file.checkpoints.at(-1), gap),
  );
  const newest = own[0]?.file.checkpoints.at(-1);
  if (newest === undefined) {
    return unclassifiable(
      `No checkpoint file here or given ends at the gap's anchor, sequence ${gap.anchorSeq} made at the time the record names, so it cannot be compared with the database. If pnpm audit:verify recorded it from a file it was given, give that file again with --anchors.`,
    );
  }
  const anchor = Object.freeze({ seq: newest.seq, at: newest.at, linkHash: newest.linkHash });
  const installation = await client.query<{ id: string }>(
    `SELECT installation_id::text AS id FROM "ekklesia_core_installation" WHERE id = 'singleton'`,
  );
  const installationId = installation.rows[0]?.id;
  const head = BigInt(gap.databaseHead);
  const covered = [
    ...new Set(
      own.flatMap((file) =>
        file.file.checkpoints
          .filter(
            (checkpoint) => /^[0-9]{1,19}$/u.test(checkpoint.seq) && BigInt(checkpoint.seq) <= head,
          )
          .map((checkpoint) => checkpoint.seq),
      ),
    ),
  ];
  const stored = new Map<string, string>();
  if (covered.length > 0) {
    const rows = await client.query<{ seq: string; link_hash: Buffer }>(
      `SELECT l.seq::text AS seq, l.link_hash FROM "ekklesia_core_security_audit_link" AS l
        WHERE l.seq = ANY ($1::bigint[])`,
      [covered],
    );
    for (const row of rows.rows) {
      stored.set(row.seq, row.link_hash.toString("hex"));
    }
  }
  const trusted = new Map(evidence.trustedKeys.map((key) => [key.keyId, key.publicKey]));
  const reasons: string[] = [];
  for (const file of own) {
    if (installationId === undefined || file.file.installationId !== installationId) {
      reasons.push(`${file.label} belongs to another installation.`);
      continue;
    }
    const disagree = file.file.checkpoints.filter(
      (checkpoint) =>
        covered.includes(checkpoint.seq) && stored.get(checkpoint.seq) !== checkpoint.linkHash,
    ).length;
    if (disagree > 0) {
      reasons.push(
        `${disagree} checkpoint(s) in ${file.label} disagree with the database at or before sequence ${gap.databaseHead}, its head when the restore was found: the restored history is not the history the anchor saw.`,
      );
    }
    const invalid = file.file.checkpoints.filter((checkpoint) => {
      const key = checkpoint.keyId === null ? undefined : trusted.get(checkpoint.keyId);
      return (
        key !== undefined &&
        !verifySecurityAuditCheckpointSignature(installationId, checkpoint, key)
      );
    }).length;
    if (invalid > 0) {
      reasons.push(
        `${invalid} checkpoint(s) in ${file.label} have a signature that fails against a trusted key: forged or damaged evidence.`,
      );
    }
  }
  if (reasons.length > 0) {
    return Object.freeze({
      result: "disagrees",
      anchor,
      databaseHead: gap.databaseHead,
      reasons: Object.freeze(reasons),
    });
  }
  const through = covered.reduce<bigint | null>(
    (highest, seq) => (highest === null || BigInt(seq) > highest ? BigInt(seq) : highest),
    null,
  );
  const fields = {
    anchor,
    databaseHead: gap.databaseHead,
    compared: covered.length,
    comparedThrough: through === null ? null : through.toString(),
  };
  return covered.length === 0
    ? Object.freeze({ result: "no-overlap" as const, ...fields })
    : Object.freeze({ result: "matches" as const, ...fields });
}

/**
 * Why `--reason restored-from-backup` is refused for a gap: empty when its anchor classifies as the
 * expected truncation (`matches` or `no-overlap`), and a cluster gap, which names no anchor, is never
 * refused.
 */
export async function securityAuditGapDisagreements(
  client: Pick<PoolClient, "query">,
  gap: SecurityAuditGapFacts,
  evidence: SecurityAuditGapEvidence | undefined,
): Promise<readonly string[]> {
  if (gap.evidence !== "anchor") {
    return Object.freeze([]);
  }
  const classification = await classifySecurityAuditGap(client, gap, evidence);
  return "reasons" in classification ? classification.reasons : Object.freeze([]);
}

/**
 * A restore the restored database itself records, from anchor evidence (ADR 0102 §15 steps 6 to 8):
 * its `audit.restore.detected` record names the head it found and its anchor's newest checkpoint, and
 * is the only such record for that checkpoint (its idempotency key names it, and is unique). An
 * `audit.gap.acknowledge` with the reason `restored-from-backup` caused by it, which
 * `acknowledgeSecurityAuditGap` refuses unless that anchor classified as the expected truncation,
 * makes it an acknowledged gap.
 */
export interface SecurityAuditRecordedRestore {
  /** The `audit.restore.detected` record's sealed sequence number. */
  readonly detectedSeq: number;
  readonly databaseHead: number;
  readonly anchorSeq: number;
  readonly anchorAt: string;
  /** The first 16 hex digits of the anchor checkpoint's link hash. */
  readonly anchorLink: string;
  /** The sealed sequence number of its first `restored-from-backup` acknowledgement; null if none. */
  readonly acknowledgedSeq: number | null;
}

/**
 * Every restore the database records from anchor evidence, for a later restore check (ADR 0122):
 * each sealed `audit.restore.detected` record of Core's with anchor evidence, a head, and an
 * idempotency key naming exactly the anchor checkpoint its metadata names (the key is unique, so no
 * second record can name that checkpoint), with the first sealed `restored-from-backup`
 * acknowledgement caused by it, if any. A record naming no head or anchor is left out.
 *
 * These rows are the database's word only: anything holding the database role could append one.
 * `securityAuditAbandonedBranches` relies on them only as far as the signed anchors bear them out.
 */
export async function readSecurityAuditRecordedRestores(
  client: Pick<PoolClient, "query">,
): Promise<readonly SecurityAuditRecordedRestore[]> {
  const rows = await client.query<{
    database_head: string | null;
    anchor_seq: string | null;
    anchor_at: string | null;
    idempotency_key: string | null;
    detected_seq: string;
    acknowledged_seq: string | null;
  }>(
    `SELECT d.metadata ->> 'databaseHead' AS database_head, d.metadata ->> 'anchorSeq' AS anchor_seq,
            d.metadata ->> 'anchorAt' AS anchor_at, d.idempotency_key,
            ld.seq::text AS detected_seq,
            (SELECT min(lk.seq)
               FROM "ekklesia_core_security_audit" AS k
               JOIN "ekklesia_core_security_audit_link" AS lk ON lk.record_id = k.id
              WHERE k.caused_by = d.id AND k.action = 'audit.gap.acknowledge'
                AND k.outcome = 'succeeded' AND k.source = 'core'
                AND k.metadata ->> 'reason' = 'restored-from-backup')::text AS acknowledged_seq
       FROM "ekklesia_core_security_audit" AS d
       JOIN "ekklesia_core_security_audit_link" AS ld ON ld.record_id = d.id
      WHERE d.action = 'audit.restore.detected' AND d.outcome = 'succeeded' AND d.source = 'core'
        AND d.module_id IS NULL AND d.metadata ->> 'evidence' = 'anchor'
      ORDER BY ld.seq`,
  );
  const count = (value: string | null) =>
    value !== null && /^[0-9]{1,15}$/u.test(value) ? Number(value) : null;
  const restores: SecurityAuditRecordedRestore[] = [];
  for (const row of rows.rows) {
    const databaseHead = count(row.database_head);
    const anchorSeq = count(row.anchor_seq);
    const anchorLink = securityAuditRestoreAnchorLink(row.idempotency_key);
    const detectedSeq = count(row.detected_seq);
    const acknowledgedSeq = count(row.acknowledged_seq);
    if (
      databaseHead === null ||
      anchorSeq === null ||
      row.anchor_at === null ||
      anchorLink === null ||
      detectedSeq === null ||
      (row.acknowledged_seq !== null && acknowledgedSeq === null) ||
      row.idempotency_key !== `audit.restore.detected:anchor:${anchorSeq}:${anchorLink}`
    ) {
      continue;
    }
    restores.push(
      Object.freeze({
        detectedSeq,
        databaseHead,
        anchorSeq,
        anchorAt: row.anchor_at,
        anchorLink,
        acknowledgedSeq,
      }),
    );
  }
  return Object.freeze(restores);
}
