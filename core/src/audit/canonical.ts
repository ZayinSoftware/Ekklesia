import { createHash } from "node:crypto";

/**
 * How a record and the chain are hashed (ADR 0080 §6). This is a durable format: the verifier, a
 * later standalone verifier (plan task 12), and an export recompute exactly these bytes, so any
 * change needs a new chain version, never an edit here.
 *
 * - **Canonical record.** The JSON object of the record's envelope fields (ADR 0080 §2), with every
 *   field whose value is null **left out**, serialized by RFC 8785 (JSON Canonicalization Scheme).
 *   Leaving nulls out means a nullable field added to the envelope later changes no existing
 *   record's hash. The appending transaction's id (`xid`) and the reader's `position` are **not**
 *   part of it: they are the reader's, and a re-baseline after a restore rewrites `xid`
 *   (ADR 0075 §3).
 * - **Record hash.** `SHA-256(UTF-8(canonical record))`.
 * - **Link hash.** `SHA-256(prevLinkHash ‖ seq ‖ recordHash)`: the previous link's 32 raw bytes, the
 *   sequence number as 8 bytes unsigned big-endian, and the record hash's 32 raw bytes.
 * - **Genesis.** The first link's `prevLinkHash` is
 *   `SHA-256(UTF-8("ekklesia.security-audit.chain.v1\n" + installation identifier))`, the identifier
 *   in lower-case hyphenated form, so a chain cannot be spliced in from another installation.
 */

export const SECURITY_AUDIT_CHAIN_VERSION = "ekklesia.security-audit.chain.v1";

type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** Thrown for a value RFC 8785 cannot represent. Never carries the value. */
export class CanonicalJsonError extends Error {
  constructor() {
    super("The value cannot be canonicalized.");
    this.name = "CanonicalJsonError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * RFC 8785 for the JSON this store holds: object members sorted by their names' UTF-16 code units,
 * no whitespace, strings and numbers serialized as ECMAScript's `JSON.stringify` does (which is
 * what RFC 8785 specifies for both).
 */
export function canonicalJson(value: unknown): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        throw new CanonicalJsonError();
      }
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new CanonicalJsonError();
      }
      const entries = Object.entries(value as Record<string, unknown>).filter(
        ([, member]) => member !== undefined,
      );
      // Default `sort` compares UTF-16 code units, which is RFC 8785's order.
      entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
      return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`).join(",")}}`;
    }
    default:
      throw new CanonicalJsonError();
  }
}

/** One record exactly as the store holds it, every value in its stored text form. */
export interface StoredSecurityAuditRecord {
  readonly id: string;
  readonly envelope_version: number;
  readonly imported: boolean;
  readonly source: string;
  readonly module_id: string | null;
  readonly category: string;
  readonly action: string;
  readonly action_version: number;
  readonly outcome: string;
  readonly reason_code: string | null;
  readonly actor_kind: string;
  readonly actor_id: string | null;
  readonly authority: string | null;
  readonly actor_session_id: string | null;
  readonly operator_label: string | null;
  readonly operator_system_user: string | null;
  readonly target_kind: string | null;
  readonly target_id: string | null;
  readonly subject_account_id: string | null;
  readonly permission_id: string | null;
  readonly scope: string | null;
  readonly protection_level: string | null;
  readonly metadata: unknown;
  readonly correlation_id: string | null;
  readonly caused_by: string | null;
  readonly client_network: string | null;
  readonly client_kind: string | null;
  readonly retention_class: string;
  readonly idempotency_key: string | null;
  /** UTC, microsecond precision, `YYYY-MM-DDTHH:MM:SS.ffffffZ`. */
  readonly occurred_at: string;
}

/**
 * The columns, in their stored text forms, that `StoredSecurityAuditRecord` needs. `occurred_at` is
 * formatted by PostgreSQL itself, at its full microsecond precision, so no client clock or parser
 * can change it.
 */
export const STORED_SECURITY_AUDIT_RECORD_COLUMNS = `a."id"::text AS "id", a."envelope_version", a."imported", a."source",
  a."module_id", a."category", a."action", a."action_version", a."outcome", a."reason_code",
  a."actor_kind", a."actor_id", a."authority", a."actor_session_id", a."operator_label",
  a."operator_system_user", a."target_kind", a."target_id", a."subject_account_id",
  a."permission_id", a."scope", a."protection_level", a."metadata", a."correlation_id",
  a."caused_by"::text AS "caused_by", a."client_network"::text AS "client_network",
  a."client_kind", a."retention_class", a."idempotency_key",
  to_char(a."occurred_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurred_at"`;

function present<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

/** The canonical record object: ADR 0080 §2's envelope, null fields left out. */
export function canonicalSecurityAuditRecord(record: StoredSecurityAuditRecord): JsonObject {
  const operatorLabel =
    record.operator_label === null && record.operator_system_user === null
      ? undefined
      : { label: present(record.operator_label), systemUser: present(record.operator_system_user) };
  const target =
    record.target_kind === null
      ? undefined
      : { kind: record.target_kind, id: present(record.target_id) };
  const canonical: Record<string, unknown> = {
    id: record.id,
    envelopeVersion: record.envelope_version,
    imported: record.imported,
    source: record.source,
    moduleId: present(record.module_id),
    category: record.category,
    action: record.action,
    actionVersion: record.action_version,
    outcome: record.outcome,
    reasonCode: present(record.reason_code),
    actor: { kind: record.actor_kind, id: present(record.actor_id) },
    authority: present(record.authority),
    actorSessionId: present(record.actor_session_id),
    operatorLabel,
    target,
    subjectAccountId: present(record.subject_account_id),
    permissionId: present(record.permission_id),
    scope: present(record.scope),
    protectionLevel: present(record.protection_level),
    metadata: record.metadata,
    correlationId: present(record.correlation_id),
    causedBy: present(record.caused_by),
    clientNetwork: present(record.client_network),
    clientKind: present(record.client_kind),
    retentionClass: record.retention_class,
    idempotencyKey: present(record.idempotency_key),
    occurredAt: record.occurred_at,
  };
  return JSON.parse(canonicalJson(canonical)) as JsonObject;
}

function sha256(...parts: readonly (Buffer | string)[]): Buffer {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
  }
  return hash.digest();
}

export function securityAuditRecordHash(record: StoredSecurityAuditRecord): Buffer {
  return securityAuditCanonicalRecordHash(canonicalSecurityAuditRecord(record));
}

/** The record hash of a record already in its canonical object form (an export's records). */
export function securityAuditCanonicalRecordHash(record: unknown): Buffer {
  return sha256(Buffer.from(canonicalJson(record), "utf8"));
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function securityAuditGenesisHash(installationId: string): Buffer {
  const normalized = installationId.toLowerCase();
  if (!uuidPattern.test(normalized)) {
    throw new CanonicalJsonError();
  }
  return sha256(Buffer.from(`${SECURITY_AUDIT_CHAIN_VERSION}\n${normalized}`, "utf8"));
}

export function securityAuditLinkHash(
  prevLinkHash: Buffer,
  seq: bigint,
  recordHash: Buffer,
): Buffer {
  if (
    prevLinkHash.length !== 32 ||
    recordHash.length !== 32 ||
    seq < 1n ||
    seq > 0xffff_ffff_ffff_ffffn
  ) {
    throw new CanonicalJsonError();
  }
  const sequence = Buffer.alloc(8);
  sequence.writeBigUInt64BE(seq);
  return sha256(prevLinkHash, sequence, recordHash);
}
