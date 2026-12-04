import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  canonicalSecurityAuditRecord,
  STORED_SECURITY_AUDIT_RECORD_COLUMNS,
  type StoredSecurityAuditRecord,
} from "./canonical.js";
import {
  type SecurityAuditSigningKeyPublic,
  securityAuditSigningKeyId,
} from "./checkpoint-format.js";
import { SecurityAuditError } from "./errors.js";
import { serializeSecurityAuditExportLine } from "./export-format.js";
import { checkpointFromRow, SECURITY_AUDIT_CHECKPOINT_COLUMNS } from "./verify.js";
import { appendSecurityAuditRecordWith } from "./writer.js";

/**
 * `pnpm audit:export` (ADR 0080 §9; plan task 12): the host operator's full, verifiable export, in
 * the format of `./export-format.ts`. Host-only: there is no HTTP route, no reader permission, and no
 * redaction yet (slice 5). A host operator already holds the database credential, so the export
 * gives them nothing the database does not, in a form the standalone verifier checks anywhere.
 *
 * It reads one `REPEATABLE READ` snapshot, so the export is one consistent state, and records
 * `audit.export` (counts only) in the **same** transaction, before writing the first line: if the
 * export cannot be written completely, the transaction rolls back and nothing is recorded; if the
 * record cannot be written, nothing is exported. The record is not in the export it describes: it is
 * sealed afterwards, like any other.
 */

export interface SecurityAuditExportSummary {
  readonly recordId: string;
  readonly links: number;
  readonly records: number;
  readonly checkpoints: number;
  readonly head: string | null;
}

export interface SecurityAuditExportOperator {
  readonly label: string;
  readonly systemUser?: string | undefined;
}

const pageSize = 1_000;

export async function exportSecurityAudit(
  pool: Pool,
  write: (text: string) => Promise<void>,
  operator: SecurityAuditExportOperator,
  hostKeys: readonly SecurityAuditSigningKeyPublic[] = [],
): Promise<SecurityAuditExportSummary> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  let destroy = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      const summary = await exportIn(client, write, operator, hostKeys);
      if ((await client.query("COMMIT")).command !== "COMMIT") {
        throw new SecurityAuditError("SECURITY_AUDIT_APPEND_FAILED");
      }
      return summary;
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

async function exportIn(
  client: PoolClient,
  write: (text: string) => Promise<void>,
  operator: SecurityAuditExportOperator,
  hostKeys: readonly SecurityAuditSigningKeyPublic[],
): Promise<SecurityAuditExportSummary> {
  const installation = await client.query<{ id: string }>(
    `SELECT installation_id::text AS id FROM "ekklesia_core_installation" WHERE id = 'singleton'`,
  );
  const installationId = installation.rows[0]?.id;
  if (typeof installationId !== "string") {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  const totals = await client.query<{
    links: string;
    records: string;
    checkpoints: string;
    head: string | null;
  }>(
    `SELECT (SELECT count(*) FROM "ekklesia_core_security_audit_link")::text AS links,
            (SELECT count(*) FROM "ekklesia_core_security_audit_link" AS l
               JOIN "ekklesia_core_security_audit" AS a ON a.id = l.record_id)::text AS records,
            (SELECT count(*) FROM "ekklesia_core_security_audit_checkpoint")::text AS checkpoints,
            (SELECT max(seq) FROM "ekklesia_core_security_audit_link")::text AS head`,
  );
  const total = totals.rows[0];
  const summary = {
    links: Number(total?.links ?? "0"),
    records: Number(total?.records ?? "0"),
    checkpoints: Number(total?.checkpoints ?? "0"),
    head: total?.head ?? null,
  };
  const recordId = await appendSecurityAuditRecordWith(client, {
    action: "audit.export",
    actor: { kind: "operator" },
    authority: "operator",
    operatorLabel: { label: operator.label, systemUser: operator.systemUser },
    correlationId: `cli-${randomUUID()}`,
    metadata: {
      links: summary.links,
      records: summary.records,
      checkpoints: summary.checkpoints,
      ...(summary.head === null ? {} : { head: Number(summary.head) }),
    },
  });

  await write(
    serializeSecurityAuditExportLine({
      type: "header",
      installationId,
      exportedAt: new Date().toISOString(),
      head: summary.head,
    }),
  );
  // Every key the installation names: the host's, and any registered in the audit. A verifier
  // trusts none of them for being here.
  const registered = await client.query<{ key_id: string | null; public_key: string | null }>(
    `SELECT DISTINCT a.metadata ->> 'keyId' AS key_id, a.metadata ->> 'publicKey' AS public_key
       FROM "ekklesia_core_security_audit" AS a
      WHERE a.action = 'audit.signing-key.register' AND a.outcome = 'succeeded'`,
  );
  const keys = new Map(hostKeys.map((key) => [key.keyId, key]));
  for (const row of registered.rows) {
    if (
      typeof row.key_id === "string" &&
      typeof row.public_key === "string" &&
      /^[0-9a-f]{64}$/u.test(row.public_key) &&
      !keys.has(row.key_id) &&
      // A registration whose fingerprint is not its key's own is not exported.
      securityAuditSigningKeyId(Buffer.from(row.public_key, "hex")) === row.key_id
    ) {
      keys.set(row.key_id, {
        keyId: row.key_id,
        publicKey: Buffer.from(row.public_key, "hex").toString("base64"),
      });
    }
  }
  let signingKeys = 0;
  for (const key of keys.values()) {
    await write(serializeSecurityAuditExportLine({ type: "signing-key", ...key }));
    signingKeys += 1;
  }
  let checkpoints = 0;
  let afterNumber = "0";
  for (;;) {
    const rows = await client.query<Parameters<typeof checkpointFromRow>[0] & { number: string }>(
      `SELECT c.number::text AS number, ${SECURITY_AUDIT_CHECKPOINT_COLUMNS}
         FROM "ekklesia_core_security_audit_checkpoint" AS c
        WHERE c.number > $1::bigint ORDER BY c.number LIMIT $2`,
      [afterNumber, pageSize],
    );
    if (rows.rows.length === 0) {
      break;
    }
    for (const row of rows.rows) {
      const checkpoint = checkpointFromRow(row);
      if (checkpoint !== undefined) {
        await write(serializeSecurityAuditExportLine({ type: "checkpoint", ...checkpoint }));
        checkpoints += 1;
      }
    }
    afterNumber = rows.rows[rows.rows.length - 1]?.number ?? afterNumber;
  }
  let links = 0;
  let after = "0";
  for (;;) {
    const rows = await client.query<{
      seq: string;
      record_id: string;
      retention_class: string;
      occurred_at: string;
      sealed_at: string;
      record_hash: Buffer;
      prev_link_hash: Buffer;
      link_hash: Buffer;
    }>(
      `SELECT l.seq::text AS seq, l.record_id::text AS record_id, l.retention_class,
              to_char(l.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
              to_char(l.sealed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sealed_at,
              l.record_hash, l.prev_link_hash, l.link_hash
         FROM "ekklesia_core_security_audit_link" AS l
        WHERE l.seq > $1::bigint ORDER BY l.seq LIMIT $2`,
      [after, pageSize],
    );
    if (rows.rows.length === 0) {
      break;
    }
    const records = await client.query<StoredSecurityAuditRecord>(
      `SELECT ${STORED_SECURITY_AUDIT_RECORD_COLUMNS}
         FROM "ekklesia_core_security_audit" AS a WHERE a."id" = ANY ($1::uuid[])`,
      [rows.rows.map((row) => row.record_id)],
    );
    const byId = new Map(records.rows.map((record) => [record.id, record]));
    for (const row of rows.rows) {
      const record = byId.get(row.record_id);
      await write(
        serializeSecurityAuditExportLine({
          type: "link",
          seq: row.seq,
          recordId: row.record_id,
          retentionClass: row.retention_class,
          occurredAt: row.occurred_at,
          sealedAt: row.sealed_at,
          recordHash: row.record_hash.toString("hex"),
          prevLinkHash: row.prev_link_hash.toString("hex"),
          linkHash: row.link_hash.toString("hex"),
          record: record === undefined ? null : canonicalSecurityAuditRecord(record),
        }),
      );
      links += 1;
    }
    after = rows.rows[rows.rows.length - 1]?.seq ?? after;
  }
  await write(serializeSecurityAuditExportLine({ type: "end", links, checkpoints, signingKeys }));
  return Object.freeze({
    recordId,
    links,
    records: summary.records,
    checkpoints,
    head: summary.head,
  });
}
