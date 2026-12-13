import type { Pool, PoolClient } from "pg";
import type { SecurityAuditSuspectKeysFile } from "./suspect-keys.js";
import {
  type SecurityAuditAnchor,
  type SecurityAuditAssurance,
  type SecurityAuditChainReport,
  SecurityAuditChainVerifier,
  type SecurityAuditTrustedKey,
} from "./assurance.js";
import {
  STORED_SECURITY_AUDIT_RECORD_COLUMNS,
  type StoredSecurityAuditRecord,
  securityAuditRecordHash,
} from "./canonical.js";
import {
  parseSecurityAuditCheckpoint,
  type SecurityAuditCheckpoint,
  type SecurityAuditSigningKeyPublic,
  securityAuditSigningKeyId,
} from "./checkpoint-format.js";
import { SecurityAuditError } from "./errors.js";
import { checkSecurityAuditIntegrity, type SecurityAuditIntegrity } from "./integrity.js";

/**
 * `pnpm audit:verify`'s engine (ADR 0080 §6): it reads the tables in one consistent read-only
 * snapshot, a page at a time, so memory is bounded however long the history, and feeds them to the
 * one verification engine (`./assurance.ts`) the standalone verifier also uses.
 *
 * Findings, each with the sequence numbers involved: *altered*, *missing* (pruning does not exist
 * yet, so no absence is explained by policy), *removed or reordered*, *rewritten* (a checkpoint or
 * an anchor disagrees with a link, or a signature fails against a trusted key), and *truncated* (a
 * checkpoint or an anchor names a link beyond the head).
 *
 * **What it can establish.** A chain that recomputes proves only that the stored links and records
 * agree with each other. Checkpoints in the database prove integrity up to the newest one signed by
 * a trusted key, and never completeness: whoever removes the newest records can remove the newest
 * checkpoints too. Only an **anchor** (the host's checkpoint file, a copy, an export, or a printed
 * reference) can establish completeness, and only as far as it reaches; the report names what that
 * anchor is independent of. Everything after it is *completeness cannot be established*.
 */

export type { SecurityAuditFinding, SecurityAuditFindingKind } from "./assurance.js";
export type { SecurityAuditAssurance };

/** A restore found earlier (`audit.restore.detected`), and its acknowledgement, if any. */
export interface SecurityAuditRestoreGap {
  readonly recordId: string;
  readonly occurredAt: string;
  readonly evidence: "cluster" | "anchor";
  readonly databaseHead: number | null;
  readonly anchorSeq: number | null;
  readonly anchorAt: string | null;
  /** The first 16 hex digits of the anchor's link hash, from the record's idempotency key: with
   * `anchorSeq` and `anchorAt`, it names the anchor's newest checkpoint exactly. */
  readonly anchorLink: string | null;
  /** The earliest acknowledgement recorded, whoever wrote it; see `acknowledgements`. */
  readonly acknowledged: { readonly at: string; readonly reason: string } | null;
  /** Every acknowledgement recorded for it (at most 10), earliest first. Only one a marker on the
   * audit worker's host names counts for anything (`core/src/audit/checkpoint-file.ts`). */
  readonly acknowledgements: readonly {
    readonly id: string;
    readonly at: string;
    readonly reason: string;
  }[];
}

export interface SecurityAuditVerification extends SecurityAuditChainReport {
  readonly unsealed: { readonly count: number; readonly oldestOccurredAt: string | null };
  readonly integrity: SecurityAuditIntegrity;
  readonly restoreDetected: boolean;
  /**
   * Rows of the frozen `ekklesia_core_authorization_audit` with no imported record. Migration 0011
   * imported every row and froze the table, so any such row was written afterwards, with the freeze
   * bypassed (for example by an earlier release after a rollback onto the migrated database, which
   * is not supported). Such rows are **not** imported automatically: they are reported, every time,
   * so they are never silently outside the audit, and the frozen table keeps them.
   */
  readonly legacyNotImported: number;
  /**
   * ADR 0080 §6, *inconsistent with state*: current security rows with no record of their creation.
   * A heuristic for records deleted before sealing, and for rows written without attribution while
   * triggers were off, or with forged attribution and no service record. Reported, never counted as
   * a chain problem: it can also mean a row older than any audit.
   */
  readonly inconsistent: {
    /** Grants with no `grant.create`, or, for a relationship grant, no `grant.relationship.create`
     * either (ADR 0096 §6). */
    readonly grantsWithoutCreation: number;
    readonly ownersWithoutGrant: number;
    /**
     * Active devices with no `device.pairing.complete` (ADR 0080 §6's own example), excluding the
     * devices migration 0017 baselined as older than any such record (ADR 0086 §5).
     */
    readonly devicesWithoutPairing: number;
    /**
     * Stored enablement decisions with no `module.enable` or `module.disable` for their module,
     * excluding the decisions migration 0017 baselined.
     */
    readonly modulesWithoutDecision: number;
    /** Roles with no `role.create` (ADR 0087 §7). The table is new in migration 0018, so it
     * needs no baseline. */
    readonly rolesWithoutCreation: number;
    /** Role assignments, revoked or not, with no `role.assign`. */
    readonly assignmentsWithoutCreation: number;
    /** Permission records with no `permission.registered`. */
    readonly permissionRecordsWithoutRegistration: number;
  };
  /**
   * The consistency baseline (ADR 0086 §5): what migration 0017 counted as older than its records,
   * and whether the table still matches the one sealed `audit.consistency.baseline` record it wrote.
   * `matches` is false when the table and the record disagree, when there is more than one such
   * record, or when the table has rows but no record. That is a protection problem, never routine.
   */
  readonly baseline: {
    readonly devices: number;
    readonly moduleDecisions: number;
    readonly matches: boolean;
  };
  /** Restores recorded in the audit, newest first, with their acknowledgements. */
  readonly restoreGaps: readonly SecurityAuditRestoreGap[];
  /**
   * `audit.signing-key.suspect` records, newest first (at most `SECURITY_AUDIT_SUSPECT_RECORDS_READ`):
   * what the database says was marked. Only the host's marker is applied; a record the marker does not
   * name is reported, and counts for nothing (slice S12-2).
   */
  readonly suspectRecords: readonly { readonly recordId: string; readonly keyId: string | null }[];
  readonly installationId: string;
}

/** The independent evidence a verification is given: never read from the database it checks. */
export interface SecurityAuditVerificationEvidence {
  readonly anchors?: readonly SecurityAuditAnchor[];
  readonly trustedKeys?: readonly SecurityAuditTrustedKey[];
  readonly trustedFingerprints?: readonly { readonly keyId: string; readonly label: string }[];
  /** The host's suspect-key marker (`suspect-keys.json`), never anything the database holds. */
  readonly suspectKeyMarker?: SecurityAuditSuspectKeysFile;
}

/** The most `audit.signing-key.suspect` records a verification reads. */
export const SECURITY_AUDIT_SUSPECT_RECORDS_READ = 64;

export { SECURITY_AUDIT_FINDINGS_LISTED } from "./assurance.js";

const pageSize = 1_000;

interface LinkRow {
  readonly seq: string;
  readonly record_id: string;
  readonly record_hash: Buffer;
  readonly prev_link_hash: Buffer;
  readonly link_hash: Buffer;
}

interface CheckpointRow {
  readonly seq: string;
  readonly link_hash: Buffer;
  readonly at: string;
  readonly key_id: string | null;
  readonly signature: Buffer | null;
}

/** The store's checkpoints, as stored. A row that does not parse is kept out and counted. */
export function checkpointFromRow(row: CheckpointRow): SecurityAuditCheckpoint | undefined {
  try {
    return parseSecurityAuditCheckpoint({
      seq: row.seq,
      linkHash: row.link_hash.toString("hex"),
      at: row.at,
      keyId: row.key_id,
      signature: row.signature === null ? null : row.signature.toString("base64"),
    });
  } catch {
    return undefined;
  }
}

export const SECURITY_AUDIT_CHECKPOINT_COLUMNS = `c.seq::text AS seq, c.link_hash,
  to_char(c.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, c.key_id, c.signature`;

async function verifyIn(
  client: PoolClient,
  evidence: SecurityAuditVerificationEvidence,
): Promise<SecurityAuditVerification> {
  const installation = await client.query<{ id: string }>(
    `SELECT installation_id::text AS id FROM "ekklesia_core_installation" WHERE id = 'singleton'`,
  );
  const installationId = installation.rows[0]?.id;
  if (typeof installationId !== "string") {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  const checkpointRows = await client.query<CheckpointRow>(
    `SELECT ${SECURITY_AUDIT_CHECKPOINT_COLUMNS}
       FROM "ekklesia_core_security_audit_checkpoint" AS c ORDER BY c.number`,
  );
  const checkpoints = checkpointRows.rows
    .map(checkpointFromRow)
    .filter((checkpoint): checkpoint is SecurityAuditCheckpoint => checkpoint !== undefined);
  // Keys the store itself names: candidates only, trusted if a fingerprint supplied from outside
  // matches (ADR 0080 §6: a registration in the chain is informational).
  const registered = await client.query<{ key_id: string | null; public_key: string | null }>(
    `SELECT a.metadata ->> 'keyId' AS key_id, a.metadata ->> 'publicKey' AS public_key
       FROM "ekklesia_core_security_audit" AS a
      WHERE a.action = 'audit.signing-key.register' AND a.outcome = 'succeeded'`,
  );
  const candidateKeys: SecurityAuditSigningKeyPublic[] = [];
  for (const row of registered.rows) {
    if (typeof row.public_key === "string" && /^[0-9a-f]{64}$/u.test(row.public_key)) {
      const raw = Buffer.from(row.public_key, "hex");
      if (securityAuditSigningKeyId(raw) === row.key_id) {
        candidateKeys.push({ keyId: row.key_id, publicKey: raw.toString("base64") });
      }
    }
  }
  const verifier = new SecurityAuditChainVerifier({
    installationId,
    checkpoints,
    anchors: evidence.anchors ?? [],
    trustedKeys: evidence.trustedKeys ?? [],
    trustedFingerprints: evidence.trustedFingerprints ?? [],
    candidateKeys,
    ...(evidence.suspectKeyMarker === undefined ? {} : { suspectKeys: evidence.suspectKeyMarker }),
  });

  let after = "0";
  for (;;) {
    const links = await client.query<LinkRow>(
      // Ordered by the bigint column itself, never the text alias (which would put "10" before "9").
      `SELECT l.seq::text AS seq, l.record_id::text AS record_id, l.record_hash, l.prev_link_hash, l.link_hash
         FROM "ekklesia_core_security_audit_link" AS l
        WHERE l.seq > $1::bigint ORDER BY l.seq LIMIT $2`,
      [after, pageSize],
    );
    if (links.rows.length === 0) {
      break;
    }
    const records = await client.query<StoredSecurityAuditRecord>(
      `SELECT ${STORED_SECURITY_AUDIT_RECORD_COLUMNS}
         FROM "ekklesia_core_security_audit" AS a WHERE a."id" = ANY ($1::uuid[])`,
      [links.rows.map((link) => link.record_id)],
    );
    const byId = new Map(records.rows.map((record) => [record.id, record]));
    for (const link of links.rows) {
      const record = byId.get(link.record_id);
      verifier.link({
        seq: BigInt(link.seq),
        recordHash: link.record_hash,
        prevLinkHash: link.prev_link_hash,
        linkHash: link.link_hash,
        recomputedRecordHash: record === undefined ? null : securityAuditRecordHash(record),
      });
    }
    after = links.rows[links.rows.length - 1]?.seq ?? after;
  }
  const report = verifier.finish();

  const unsealed = await client.query<{ count: string; oldest: string | null }>(
    `SELECT count(*)::text AS count,
            to_char(min(a.occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS oldest
       FROM "ekklesia_core_security_audit" AS a
      WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit_link" AS l WHERE l.record_id = a.id)`,
  );
  const sealer = await client.query<{ restored: boolean }>(
    `SELECT restore_detected_at IS NOT NULL AS restored FROM "ekklesia_core_security_audit_sealer" WHERE reader = 'sealer'`,
  );
  const legacy = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM "ekklesia_core_authorization_audit" AS o
        WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a WHERE a.id = o.id AND a.imported)`,
  );
  // Before migration 0017 (a new image ahead of its migrations) there is no baseline, and no device
  // or module record could exist yet: those two counts are not computed rather than reported as
  // every device and decision missing a record. The grant and owner checks run as before.
  const has0017 = await client.query<{ present: boolean }>(
    "SELECT to_regclass('public.ekklesia_core_security_audit_baseline') IS NOT NULL AS present",
  );
  const sinceSlice7 = has0017.rows[0]?.present === true;
  // Likewise before migration 0018: no role, assignment, or permission record exists to count.
  const has0018 = await client.query<{ present: boolean }>(
    "SELECT to_regclass('public.ekklesia_core_permission_record') IS NOT NULL AS present",
  );
  const sinceRoles = has0018.rows[0]?.present === true;
  const inconsistent = await client.query<{
    grants: string;
    owners: string;
    devices: string;
    modules: string;
    roles: string;
    assignments: string;
    records: string;
  }>(
    `SELECT
       (SELECT count(*) FROM "ekklesia_core_grant" AS g
         WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a
                            WHERE (a.action = 'grant.create'
                                   OR (g.source_kind = 'relationship'
                                       AND a.action = 'grant.relationship.create'))
                              AND a.outcome = 'succeeded'
                              AND a.target_kind = 'grant' AND a.target_id = g.id::text))::text AS grants,
       (SELECT count(*) FROM "ekklesia_core_platform_owner" AS o
         WHERE o.revoked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a
                            WHERE a.action = 'platform_owner.grant' AND a.outcome = 'succeeded'
                              AND a.subject_account_id = o.user_id))::text AS owners,
       ${
         sinceSlice7
           ? `(SELECT count(*) FROM "ekklesia_core_device" AS d
         WHERE d.revoked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit_baseline" AS b
                            WHERE b.kind = 'device' AND b.key = d.id::text)
           AND NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a
                            WHERE a.action = 'device.pairing.complete' AND a.outcome = 'succeeded'
                              AND a.target_kind = 'device' AND a.target_id = d.id::text))::text`
           : "'0'"
} AS devices,
       ${
         sinceSlice7
           ? `(SELECT count(*) FROM "ekklesia_core_module_state" AS m
         WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit_baseline" AS b
                            WHERE b.kind = 'module-decision' AND b.key = m.module_id)
           AND NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a
                            WHERE a.action IN ('module.enable', 'module.disable') AND a.outcome = 'succeeded'
                              AND a.target_kind = 'module' AND a.target_id = m.module_id))::text`
           : "'0'"
} AS modules,
       ${
         sinceRoles
           ? `(SELECT count(*) FROM "ekklesia_core_role" AS r
         WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a
                            WHERE a.action = 'role.create' AND a.outcome = 'succeeded'
                              AND a.target_kind = 'role' AND a.target_id = r.id::text))::text`
           : "'0'"
} AS roles,
       ${
         sinceRoles
           ? `(SELECT count(*) FROM "ekklesia_core_role_assignment" AS x
         WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a
                            WHERE a.action = 'role.assign' AND a.outcome = 'succeeded'
                              AND a.target_kind = 'assignment' AND a.target_id = x.id::text))::text`
           : "'0'"
} AS assignments,
       ${
         sinceRoles
           ? `(SELECT count(*) FROM "ekklesia_core_permission_record" AS p
         WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a
                            WHERE a.action = 'permission.registered' AND a.outcome = 'succeeded'
                              AND a.target_kind = 'permission' AND a.target_id = p.permission_id))::text`
           : "'0'"
} AS records`,
  );
  // The baseline against its one sealed record: the same counts and digest the migration computed.
  const baseline = !sinceSlice7
    ? {
        rows: [
          {
            decisions: "0",
            devices: "0",
            digest: "",
            records: "0",
            recorded_decisions: null,
            recorded_devices: null,
            recorded_digest: null,
          },
        ],
      }
    : await client.query<{
        devices: string;
        decisions: string;
        digest: string;
        records: string;
        recorded_devices: string | null;
        recorded_decisions: string | null;
        recorded_digest: string | null;
      }>(
        `WITH t AS (
       SELECT count(*) FILTER (WHERE kind = 'device') AS devices,
              count(*) FILTER (WHERE kind = 'module-decision') AS decisions,
              encode(sha256(convert_to(coalesce(string_agg(kind || ':' || key, E'\n' ORDER BY kind, key), ''), 'UTF8')), 'hex') AS digest
         FROM "ekklesia_core_security_audit_baseline"),
     r AS (
       SELECT count(*) AS records,
              min(metadata ->> 'devices') AS recorded_devices,
              min(metadata ->> 'moduleDecisions') AS recorded_decisions,
              min(metadata ->> 'digest') AS recorded_digest
         FROM "ekklesia_core_security_audit"
        WHERE action = 'audit.consistency.baseline' AND source = 'core')
     SELECT t.devices::text, t.decisions::text, t.digest, r.records::text,
            r.recorded_devices, r.recorded_decisions, r.recorded_digest
       FROM t, r`,
      );
  const b = baseline.rows[0];
  const baselineRows = Number(b?.devices ?? "0") + Number(b?.decisions ?? "0");
  const baselineRecords = Number(b?.records ?? "0");
  const baselineMatches =
    baselineRecords === 0
      ? baselineRows === 0
      : baselineRecords === 1 &&
        b?.recorded_devices === b?.devices &&
        b?.recorded_decisions === b?.decisions &&
        b?.recorded_digest === b?.digest;
  const gaps = await readSecurityAuditRestoreGaps(client);
  const integrity = await checkSecurityAuditIntegrity(client);
  const suspect = await client.query<{ id: string; key_id: string | null }>(
    `SELECT a.id::text AS id, a.metadata ->> 'keyId' AS key_id
       FROM "ekklesia_core_security_audit" AS a
      WHERE a.action = 'audit.signing-key.suspect' AND a.outcome = 'succeeded' AND a.source = 'core'
      ORDER BY a.occurred_at DESC, a.id LIMIT $1`,
    [SECURITY_AUDIT_SUSPECT_RECORDS_READ],
  );
  return Object.freeze({
    ...report,
    installationId,
    unsealed: Object.freeze({
      count: Number(unsealed.rows[0]?.count ?? "0"),
      oldestOccurredAt: unsealed.rows[0]?.oldest ?? null,
    }),
    integrity,
    // A missing sealer row is reported as a restore that cannot be ruled out (#219).
    restoreDetected: sealer.rows[0] === undefined || sealer.rows[0].restored === true,
    legacyNotImported: Number(legacy.rows[0]?.count ?? "0"),
    inconsistent: Object.freeze({
      grantsWithoutCreation: Number(inconsistent.rows[0]?.grants ?? "0"),
      ownersWithoutGrant: Number(inconsistent.rows[0]?.owners ?? "0"),
      devicesWithoutPairing: Number(inconsistent.rows[0]?.devices ?? "0"),
      modulesWithoutDecision: Number(inconsistent.rows[0]?.modules ?? "0"),
      rolesWithoutCreation: Number(inconsistent.rows[0]?.roles ?? "0"),
      assignmentsWithoutCreation: Number(inconsistent.rows[0]?.assignments ?? "0"),
      permissionRecordsWithoutRegistration: Number(inconsistent.rows[0]?.records ?? "0"),
    }),
    baseline: Object.freeze({
      devices: Number(b?.devices ?? "0"),
      matches: baselineMatches,
      moduleDecisions: Number(b?.decisions ?? "0"),
    }),
    restoreGaps: gaps,
    suspectRecords: Object.freeze(
      suspect.rows.map((row) =>
        Object.freeze({
          recordId: row.id,
          keyId: row.key_id !== null && /^[0-9a-f]{64}$/u.test(row.key_id) ? row.key_id : null,
        }),
      ),
    ),
  });
}

/** The anchor's link-hash prefix an anchor restore record's idempotency key carries, or null. */
export function securityAuditRestoreAnchorLink(idempotencyKey: string | null): string | null {
  const match =
    idempotencyKey === null
      ? null
      : /^audit\.restore\.detected:anchor:[0-9]{1,19}:([0-9a-f]{16})$/u.exec(idempotencyKey);
  return match?.[1] ?? null;
}

/** How many restore records `readSecurityAuditRestoreGaps` reads per query; it reads them all. */
export const SECURITY_AUDIT_RESTORE_RECORDS_PAGE = 50;

/** How many restore records the audit holds, all of them: more than are read means some go unseen. */
export async function countSecurityAuditRestoreRecords(
  client: Pick<PoolClient, "query">,
): Promise<number> {
  const rows = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM "ekklesia_core_security_audit"
      WHERE action = 'audit.restore.detected' AND outcome = 'succeeded' AND source = 'core'`,
  );
  return Number(rows.rows[0]?.count ?? "0");
}

/**
 * Every restore the audit has recorded, newest first, each with every acknowledgement of it, in the
 * order they were made (#59). Read in pages, keyed by time and position, so a long history is read
 * whole without one unbounded query; each restore is an operator's event, so there are few.
 */
export async function readSecurityAuditRestoreGaps(
  client: Pick<PoolClient, "query">,
): Promise<readonly SecurityAuditRestoreGap[]> {
  type Row = {
    id: string;
    occurred_at: string;
    page_at: string;
    page_position: string;
    evidence: string | null;
    database_head: string | null;
    anchor_seq: string | null;
    anchor_at: string | null;
    idempotency_key: string | null;
    acknowledged_at: string | null;
    reason: string | null;
    acknowledgements: { id: string; at: string; reason: string | null }[] | null;
  };
  const rows: Row[] = [];
  let after: { at: string; position: string } | null = null;
  for (;;) {
    const page: { rows: Row[] } = await client.query<Row>(
      `SELECT d.id::text AS id,
              to_char(d.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred_at,
              to_char(d.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS page_at,
              d."position"::text AS page_position,
              d.metadata ->> 'evidence' AS evidence, d.metadata ->> 'databaseHead' AS database_head,
              d.metadata ->> 'anchorSeq' AS anchor_seq, d.metadata ->> 'anchorAt' AS anchor_at,
              d.idempotency_key,
              to_char(k.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS acknowledged_at,
              k.metadata ->> 'reason' AS reason,
              (SELECT jsonb_agg(jsonb_build_object('id', a.id::text,
                        'at', to_char(a.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                        'reason', a.metadata ->> 'reason') ORDER BY a.occurred_at, a."position")
                 FROM "ekklesia_core_security_audit" AS a
                WHERE a.action = 'audit.gap.acknowledge' AND a.outcome = 'succeeded'
                  AND a.source = 'core' AND a.caused_by = d.id) AS acknowledgements
         FROM "ekklesia_core_security_audit" AS d
         LEFT JOIN LATERAL (
           SELECT a.occurred_at, a.metadata FROM "ekklesia_core_security_audit" AS a
            WHERE a.action = 'audit.gap.acknowledge' AND a.outcome = 'succeeded' AND a.caused_by = d.id
            ORDER BY a.occurred_at LIMIT 1) AS k ON true
        WHERE d.action = 'audit.restore.detected' AND d.outcome = 'succeeded' AND d.source = 'core'
          AND ($1::timestamp IS NULL
               OR (d.occurred_at AT TIME ZONE 'UTC', d."position") < ($1::timestamp, $2::bigint))
        ORDER BY d.occurred_at DESC, d."position" DESC
        LIMIT ${SECURITY_AUDIT_RESTORE_RECORDS_PAGE}`,
      [after?.at ?? null, after?.position ?? null],
    );
    rows.push(...page.rows);
    const last = page.rows[page.rows.length - 1];
    if (page.rows.length < SECURITY_AUDIT_RESTORE_RECORDS_PAGE || last === undefined) {
      break;
    }
    after = { at: last.page_at, position: last.page_position };
  }
  const count = (value: string | null) =>
    value !== null && /^[0-9]{1,15}$/u.test(value) ? Number(value) : null;
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        recordId: row.id,
        occurredAt: row.occurred_at,
        evidence: row.evidence === "anchor" ? "anchor" : "cluster",
        databaseHead: count(row.database_head),
        anchorSeq: count(row.anchor_seq),
        anchorAt: row.anchor_at,
        anchorLink: securityAuditRestoreAnchorLink(row.idempotency_key),
        acknowledged:
          row.acknowledged_at === null
            ? null
            : Object.freeze({ at: row.acknowledged_at, reason: row.reason ?? "other" }),
        acknowledgements: Object.freeze(
          (row.acknowledgements ?? []).map((entry) =>
            Object.freeze({ id: entry.id, at: entry.at, reason: entry.reason ?? "other" }),
          ),
        ),
      }),
    ),
  );
}

/**
 * Verifies the whole chain in one `REPEATABLE READ READ ONLY` transaction, against the evidence
 * given. Writes nothing. Throws a sanitized `SECURITY_AUDIT_STORE_UNAVAILABLE` when the store cannot
 * be read.
 */
export async function verifySecurityAudit(
  pool: Pool,
  evidence: SecurityAuditVerificationEvidence = {},
): Promise<SecurityAuditVerification> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  let destroy = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      return await verifyIn(client, evidence);
    } finally {
      try {
        await client.query("ROLLBACK");
      } catch {
        destroy = true;
      }
    }
  } catch (error) {
    if (error instanceof SecurityAuditError) {
      throw error;
    }
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  } finally {
    client.release(destroy);
  }
}
