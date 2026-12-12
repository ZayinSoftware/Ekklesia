import type { Pool, PoolClient } from "pg";
import { DATABASE_ROLE_MARKER_PREFIX, databaseRoleNames } from "../database/roles.js";
import { SNAPSHOT_READER_LOCK_NAMESPACES } from "../events/index.js";
import type { SecurityAuditCheckpoint } from "./checkpoint-format.js";
import { SECURITY_AUDIT_CHECKPOINTER_LOCK_NAMESPACE } from "./checkpointer.js";
import { SecurityAuditError } from "./errors.js";
import { readSecurityAuditHostEvidence, type SecurityAuditHostEvidence } from "./host-evidence.js";
import { checkSecurityAuditIntegrity, type SecurityAuditIntegrity } from "./integrity.js";
import {
  checkpointFromRow,
  countSecurityAuditRestoreRecords,
  readSecurityAuditRestoreGaps,
  SECURITY_AUDIT_CHECKPOINT_COLUMNS,
  type SecurityAuditRestoreGap,
  type SecurityAuditVerification,
  verifySecurityAudit,
} from "./verify.js";

/**
 * What `pnpm doctor` reports about the security audit (ADR 0080 §10: `audit.store`, `audit.capture`,
 * `audit.sealing`, `audit.integrity`, and from task 12 `audit.checkpoints`, `audit.anchors`, and
 * `audit.privileges`). Read-only; it never writes a record. Counts, ages, sequence numbers,
 * fingerprints, and trigger and function names only: never a record's content.
 */

/** How the host's checkpoint file compares with the database. */
export type SecurityAuditFileComparison =
  | "not-configured"
  | "missing"
  | "unreadable"
  | "other-installation"
  | "empty"
  | "matches"
  | "behind"
  | "ahead"
  | "disagrees";
export interface SecurityAuditDiagnosis {
  /** False until the audit migration has been applied. */
  readonly installed: boolean;
  readonly records: number;
  readonly links: number;
  readonly integrity: SecurityAuditIntegrity | null;
  readonly restoreDetected: boolean;
  /** Frozen authorization audit rows with no imported record (`SecurityAuditVerification`). */
  readonly legacyNotImported: number;
  /** Boundary records held back by flood bounds, and lost, in the last 24 hours (ADR 0080 §5). */
  readonly boundary: { readonly suppressed: number; readonly lost: number };
  readonly unsealed: { readonly count: number; readonly oldestAgeSeconds: number | null };
  /** The full verification, or `"too-large"` when the chain exceeds `verifyLinkLimit`. */
  readonly verification: SecurityAuditVerification | "too-large" | null;
  /** Whether the sealer's one row exists (#219): without it restore detection cannot run. */
  readonly sealerPresent: boolean;
  /** The chain's head and the store's checkpoints. */
  readonly head: string | null;
  readonly checkpoints: {
    readonly count: number;
    readonly newest: SecurityAuditCheckpoint | null;
    readonly newestAgeSeconds: number | null;
  };
  readonly host: SecurityAuditHostEvidence | null;
  readonly fileComparison: SecurityAuditFileComparison;
  readonly restoreGaps: readonly SecurityAuditRestoreGap[];
  /** How many restore records the audit holds: more than `restoreGaps` means some were not read. */
  readonly restoreRecordCount: number;
  /** What the role this process connects as can do to the audit's tables (ADR 0080 §10
   * `audit.privileges`, ADR 0084 §5), probed with PostgreSQL's own privilege functions. */
  readonly privileges: SecurityAuditRolePrivileges | null;
  /** Who holds the sealer's and the audit worker's claims (ADR 0084 §6, P4), from `pg_locks`, which
   * every role may read, in this database only. Null before the store is installed. */
  readonly workers: SecurityAuditWorkers | null;
}

/** One claim's holder: `null` when no session holds it. Only the role's name is read. */
export interface SecurityAuditClaimHolder {
  readonly role: string | null;
}

export interface SecurityAuditWorkers {
  /** This installation's sealer role (D2), and the role this process connects as. */
  readonly sealerRole: string;
  readonly sessionRole: string;
  /** Whether the connected role owns the audit: single-role mode, where the API may seal. */
  readonly sessionOwnsAudit: boolean;
  readonly sealer: SecurityAuditClaimHolder | null;
  readonly checkpointer: SecurityAuditClaimHolder | null;
}

export interface SecurityAuditRolePrivileges {
  /** A superuser, or a member of the role that owns the audit's tables: it can change anything. */
  readonly ownsAudit: boolean;
  /** The audit's owner carries this database's owner-role marker: the installation was converted to
   * the database roles, so a role that owns the audit here is a superuser in recovery mode. */
  readonly converted: boolean;
  readonly insertRecords: boolean;
  readonly changeRecords: boolean;
  readonly updateRestoreMarker: boolean;
  readonly insertLinks: boolean;
  readonly updateSealerProgress: boolean;
  readonly changeCheckpoints: boolean;
  /** `EXECUTE` on the re-baseline or the audit worker's claim or checkpoint function: the sealer
   * role's alone from P4, and a route to the same changes as the grants above. */
  readonly callSealerFunctions: boolean;
}

export const SECURITY_AUDIT_DOCTOR_VERIFY_LIMIT = 100_000;

/** The definers only the sealer role may call (ADR 0084 P4), as `to_regprocedure` names them. */
const SEALER_ONLY_FUNCTIONS = Object.freeze([
  "ekklesia_core_security_audit_rebaseline(bigint)",
  "ekklesia_core_security_audit_checkpointer_claim()",
  "ekklesia_core_security_audit_record_checkpoint(bigint, bigint, bytea, timestamp with time zone, text, bytea)",
]);

export async function readSecurityAuditDiagnosis(
  pool: Pool,
  options: {
    readonly verifyLinkLimit?: number;
    /** The host's evidence (`readSecurityAuditHostEvidence`); none when omitted. */
    readonly hostEvidence?: SecurityAuditHostEvidence;
  } = {},
): Promise<SecurityAuditDiagnosis> {
  const limit = options.verifyLinkLimit ?? SECURITY_AUDIT_DOCTOR_VERIFY_LIMIT;
  const host = options.hostEvidence ?? (await readSecurityAuditHostEvidence({}));
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  let summary: Omit<SecurityAuditDiagnosis, "verification">;
  try {
    const installed = await client.query<{ installed: boolean }>(
      "SELECT to_regclass('ekklesia_core_security_audit_sealer') IS NOT NULL AS installed",
    );
    if (installed.rows[0]?.installed !== true) {
      return Object.freeze({
        installed: false,
        records: 0,
        links: 0,
        integrity: null,
        restoreDetected: false,
        legacyNotImported: 0,
        boundary: Object.freeze({ suppressed: 0, lost: 0 }),
        unsealed: Object.freeze({ count: 0, oldestAgeSeconds: null }),
        verification: null,
        sealerPresent: false,
        head: null,
        checkpoints: Object.freeze({ count: 0, newest: null, newestAgeSeconds: null }),
        host,
        fileComparison: host.configured ? "missing" : "not-configured",
        restoreGaps: Object.freeze([]),
        restoreRecordCount: 0,
        privileges: null,
        workers: null,
      });
    }
    const counts = await client.query<{
      records: string;
      links: string;
      unsealed: string;
      oldest_age: string | null;
      restored: boolean | null;
    }>(
      `SELECT (SELECT count(*) FROM "ekklesia_core_security_audit")::text AS records,
              (SELECT count(*) FROM "ekklesia_core_security_audit_link")::text AS links,
              count(*)::text AS unsealed,
              floor(extract(epoch FROM clock_timestamp() - min(a.occurred_at)))::text AS oldest_age,
              (SELECT restore_detected_at IS NOT NULL FROM "ekklesia_core_security_audit_sealer"
                WHERE reader = 'sealer') AS restored
         FROM "ekklesia_core_security_audit" AS a
        WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit_link" AS l WHERE l.record_id = a.id)`,
    );
    const row = counts.rows[0];
    const boundary = await client.query<{ suppressed: string; lost: string }>(
      `SELECT coalesce(sum((a.metadata ->> 'suppressed')::bigint), 0)::text AS suppressed,
              coalesce(sum((a.metadata ->> 'lost')::bigint), 0)::text AS lost
         FROM "ekklesia_core_security_audit" AS a
        WHERE a.action = 'audit.records.suppressed' AND a.occurred_at > clock_timestamp() - interval '24 hours'`,
    );
    const legacy = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "ekklesia_core_authorization_audit" AS o
        WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit" AS a WHERE a.id = o.id AND a.imported)`,
    );
    const probed = await client.query<{
      owns: boolean;
      converted: boolean;
      sealer_functions: boolean;
      insert_records: boolean;
      change_records: boolean;
      update_marker: boolean;
      insert_links: boolean;
      update_sealer: boolean;
      change_checkpoints: boolean;
    }>(
      `SELECT (r.rolsuper OR pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')) AS owns,
              coalesce(pg_catalog.shobj_description(c.relowner, 'pg_authid')
                = $1::text || 'purpose=owner; database=' || current_database(), false) AS converted,
              EXISTS (SELECT 1 FROM unnest($2::text[]) AS f(signature)
                       WHERE to_regprocedure(f.signature) IS NOT NULL
                         AND pg_catalog.has_function_privilege(to_regprocedure(f.signature), 'EXECUTE')) AS sealer_functions,
              pg_catalog.has_table_privilege('ekklesia_core_security_audit', 'INSERT') AS insert_records,
              pg_catalog.has_table_privilege('ekklesia_core_security_audit', 'UPDATE, DELETE, TRUNCATE')
                OR pg_catalog.has_any_column_privilege('ekklesia_core_security_audit', 'UPDATE') AS change_records,
              pg_catalog.has_column_privilege('ekklesia_core_security_audit_sealer', 'restore_detected_at', 'UPDATE') AS update_marker,
              pg_catalog.has_table_privilege('ekklesia_core_security_audit_link', 'INSERT, UPDATE, DELETE, TRUNCATE') AS insert_links,
              pg_catalog.has_any_column_privilege('ekklesia_core_security_audit_sealer', 'UPDATE') AS update_sealer,
              coalesce(pg_catalog.has_table_privilege(to_regclass('ekklesia_core_security_audit_checkpoint'), 'INSERT, UPDATE, DELETE, TRUNCATE'), false) AS change_checkpoints
         FROM pg_catalog.pg_roles AS r, pg_catalog.pg_class AS c
        WHERE r.rolname = current_user AND c.oid = to_regclass('ekklesia_core_security_audit')`,
      [DATABASE_ROLE_MARKER_PREFIX, SEALER_ONLY_FUNCTIONS],
    );
    const probe = probed.rows[0];
    const privileges: SecurityAuditRolePrivileges | null =
      probe === undefined
        ? null
        : Object.freeze({
            ownsAudit: probe.owns === true,
            converted: probe.converted === true,
            callSealerFunctions: probe.sealer_functions === true,
            insertRecords: probe.insert_records === true,
            changeRecords: probe.change_records === true,
            updateRestoreMarker: probe.update_marker === true,
            insertLinks: probe.insert_links === true,
            updateSealerProgress: probe.update_sealer === true,
            changeCheckpoints: probe.change_checkpoints === true,
          });
    const claims = await client.query<{
      database: string;
      session_role: string;
      session_owns: boolean;
      sealer_held: boolean;
      sealer_role: string | null;
      checkpointer_held: boolean;
      checkpointer_role: string | null;
    }>(
      `WITH held AS (
         SELECT l.classid::bigint AS namespace, a.usename::text AS role
           FROM pg_catalog.pg_locks AS l LEFT JOIN pg_catalog.pg_stat_activity AS a ON a.pid = l.pid
          WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2 AND l.objid = 1
            AND l.classid IN ($1::bigint::oid, $2::bigint::oid)
            -- Advisory locks belong to one database; pg_locks lists the whole cluster's. Without
            -- this, another installation's worker on the same cluster reads as this one's.
            AND l.database = (SELECT d.oid FROM pg_catalog.pg_database AS d
                               WHERE d.datname = current_database()))
       SELECT current_database()::text AS database, current_user::text AS session_role,
              coalesce((SELECT c.relowner = r.oid FROM pg_catalog.pg_class AS c, pg_catalog.pg_roles AS r
                         WHERE c.oid = to_regclass('ekklesia_core_security_audit') AND r.rolname = current_user), false) AS session_owns,
              EXISTS (SELECT 1 FROM held WHERE namespace = $1) AS sealer_held,
              (SELECT role FROM held WHERE namespace = $1 LIMIT 1) AS sealer_role,
              EXISTS (SELECT 1 FROM held WHERE namespace = $2) AS checkpointer_held,
              (SELECT role FROM held WHERE namespace = $2 LIMIT 1) AS checkpointer_role`,
      [SNAPSHOT_READER_LOCK_NAMESPACES["audit-sealer"], SECURITY_AUDIT_CHECKPOINTER_LOCK_NAMESPACE],
    );
    const claimRow = claims.rows[0];
    const workers: SecurityAuditWorkers | null =
      claimRow === undefined
        ? null
        : Object.freeze({
            sealerRole: databaseRoleNames(claimRow.database).sealer,
            sessionRole: claimRow.session_role,
            sessionOwnsAudit: claimRow.session_owns === true,
            sealer: claimRow.sealer_held
              ? Object.freeze({ role: claimRow.sealer_role ?? null })
              : null,
            checkpointer: claimRow.checkpointer_held
              ? Object.freeze({ role: claimRow.checkpointer_role ?? null })
              : null,
          });
    const checkpointsInstalled = await client.query<{ installed: boolean }>(
      "SELECT to_regclass('ekklesia_core_security_audit_checkpoint') IS NOT NULL AS installed",
    );
    const head = await client.query<{ seq: string; link_hash: Buffer }>(
      `SELECT l.seq::text AS seq, l.link_hash FROM "ekklesia_core_security_audit_link" AS l
        ORDER BY l.seq DESC LIMIT 1`,
    );
    let checkpoints: SecurityAuditDiagnosis["checkpoints"] = Object.freeze({
      count: 0,
      newest: null,
      newestAgeSeconds: null,
    });
    let fileComparison: SecurityAuditFileComparison = !host.configured
      ? "not-configured"
      : host.file?.status === "missing"
        ? "missing"
        : host.file?.status === "unreadable"
          ? "unreadable"
          : "empty";
    let restoreGaps: readonly SecurityAuditRestoreGap[] = Object.freeze([]);
    let restoreRecordCount = 0;
    if (checkpointsInstalled.rows[0]?.installed === true) {
      const stored = await client.query<
        Parameters<typeof checkpointFromRow>[0] & { count: string; age: string }
      >(
        `SELECT ${SECURITY_AUDIT_CHECKPOINT_COLUMNS},
                (SELECT count(*) FROM "ekklesia_core_security_audit_checkpoint")::text AS count,
                floor(extract(epoch FROM clock_timestamp() - c.at))::text AS age
           FROM "ekklesia_core_security_audit_checkpoint" AS c ORDER BY c.number DESC LIMIT 1`,
      );
      const newestRow = stored.rows[0];
      checkpoints = Object.freeze({
        count: Number(newestRow?.count ?? "0"),
        newest: newestRow === undefined ? null : (checkpointFromRow(newestRow) ?? null),
        newestAgeSeconds: newestRow === undefined ? null : Math.max(0, Number(newestRow.age)),
      });
      restoreGaps = await readSecurityAuditRestoreGaps(client);
      restoreRecordCount = await countSecurityAuditRestoreRecords(client);
      const file = host.file;
      if (file?.status === "ok") {
        const installation = await client.query<{ id: string }>(
          `SELECT installation_id::text AS id FROM "ekklesia_core_installation" WHERE id = 'singleton'`,
        );
        const fileNewest = file.file.checkpoints[file.file.checkpoints.length - 1];
        if (installation.rows[0]?.id !== file.file.installationId) {
          fileComparison = "other-installation";
        } else if (fileNewest !== undefined) {
          const at = await client.query<{ link_hash: Buffer }>(
            `SELECT l.link_hash FROM "ekklesia_core_security_audit_link" AS l WHERE l.seq = $1::bigint`,
            [fileNewest.seq],
          );
          const headSeq = head.rows[0]?.seq;
          const newestStored = checkpoints.newest;
          if (headSeq === undefined || BigInt(fileNewest.seq) > BigInt(headSeq)) {
            fileComparison = "ahead";
          } else if (at.rows[0]?.link_hash.toString("hex") !== fileNewest.linkHash) {
            fileComparison = "disagrees";
          } else if (
            newestStored !== null &&
            (newestStored.seq !== fileNewest.seq || newestStored.at !== fileNewest.at)
          ) {
            fileComparison = "behind";
          } else {
            fileComparison = "matches";
          }
        }
      }
    }
    summary = {
      installed: true,
      records: Number(row?.records ?? "0"),
      links: Number(row?.links ?? "0"),
      integrity: await checkSecurityAuditIntegrity(client),
      // A missing sealer row (#219) cannot rule a restore out.
      restoreDetected: row?.restored === true || row?.restored === null,
      sealerPresent: row?.restored !== null && row?.restored !== undefined,
      head: head.rows[0]?.seq ?? null,
      checkpoints,
      host,
      fileComparison,
      restoreGaps,
      restoreRecordCount,
      privileges,
      workers,
      legacyNotImported: Number(legacy.rows[0]?.count ?? "0"),
      boundary: Object.freeze({
        suppressed: Number(boundary.rows[0]?.suppressed ?? "0"),
        lost: Number(boundary.rows[0]?.lost ?? "0"),
      }),
      unsealed: Object.freeze({
        count: Number(row?.unsealed ?? "0"),
        oldestAgeSeconds:
          row?.oldest_age === null || row?.oldest_age === undefined
            ? null
            : Math.max(0, Number(row.oldest_age)),
      }),
    };
  } catch (error) {
    if (error instanceof SecurityAuditError) {
      throw error;
    }
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  } finally {
    client.release();
  }
  const verification =
    summary.links > limit
      ? "too-large"
      : await verifySecurityAudit(pool, {
          anchors: host.anchors,
          trustedKeys: host.trustedKeys,
          ...(host.suspectKeys.status === "ok" ? { suspectKeyMarker: host.suspectKeys.file } : {}),
        });
  return Object.freeze({ ...summary, verification });
}
