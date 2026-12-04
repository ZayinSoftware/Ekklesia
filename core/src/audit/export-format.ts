import { SECURITY_AUDIT_CHAIN_VERSION } from "./canonical.js";
import {
  isSecurityAuditInstallationId,
  parseSecurityAuditCheckpoint,
  parseSecurityAuditSigningKey,
  type SecurityAuditCheckpoint,
  SecurityAuditFormatError,
  type SecurityAuditSigningKeyPublic,
} from "./checkpoint-format.js";

/**
 * The verifiable export (ADR 0080 §6 and §9; Stage 2 implementation plan, task 12), version 1. An
 * export by a host operator holds the whole chain: every link, every record in the exact canonical
 * form its hash covers (`./canonical.ts`), every checkpoint, and the signing keys the installation
 * knows. It can be verified anywhere with the standalone verifier and the published algorithm, and,
 * kept off the server, it is an anchor.
 *
 * **JSON Lines**, UTF-8, one object per line, so a verifier streams it with bounded memory. **LF
 * (U+000A) alone ends a line** (CRLF is read too); U+2028 and U+2029 are ordinary characters, written
 * escaped since #274 and read raw from an export written before (`./export-lines.ts`). The order is
 * fixed, and a verifier refuses any other:
 *
 * 1. `{"type":"header","format":"ekklesia.security-audit.export.v1","chain":"ekklesia.security-audit.chain.v1","installationId":…,"exportedAt":…,"head":"<seq>"|null}`
 * 2. zero or more `{"type":"signing-key","keyId":…,"publicKey":…}`: keys the installation names. A
 *    verifier **never** trusts one because it is here; only a fingerprint supplied independently
 *    makes it trusted.
 * 3. zero or more `{"type":"checkpoint",…}`, as stored, in the order they were recorded.
 * 4. one `{"type":"link",…,"record":{…}|null}` per link, `seq` 1 to `head` in order; `record` is null
 *    when the link's record is absent.
 * 5. `{"type":"end","links":n,"checkpoints":n,"signingKeys":n}`: a file cut short has no end line, and
 *    is reported as incomplete.
 *
 * No line may exceed 1 MiB. An export carries what the records carry (identifiers, never secrets or
 * content: ADR 0080 §4), and is written with mode 600: it is the operator's to keep safe.
 */

export const SECURITY_AUDIT_EXPORT_FORMAT = "ekklesia.security-audit.export.v1";
export const SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES = 1_048_576;
/** More checkpoints than this in one export is refused: memory stays bounded. */
export const SECURITY_AUDIT_EXPORT_MAX_CHECKPOINTS = 2_000_000;

export interface SecurityAuditExportHeader {
  readonly installationId: string;
  readonly exportedAt: string;
  readonly head: string | null;
}

export interface SecurityAuditExportLink {
  readonly seq: string;
  readonly recordId: string;
  readonly retentionClass: string;
  readonly occurredAt: string;
  readonly sealedAt: string;
  readonly recordHash: string;
  readonly prevLinkHash: string;
  readonly linkHash: string;
  /** The record's canonical object, exactly as hashed, or null when absent. */
  readonly record: Readonly<Record<string, unknown>> | null;
}

export type SecurityAuditExportLine =
  | ({ readonly type: "header" } & SecurityAuditExportHeader)
  | ({ readonly type: "signing-key" } & SecurityAuditSigningKeyPublic)
  | ({ readonly type: "checkpoint" } & SecurityAuditCheckpoint)
  | ({ readonly type: "link" } & SecurityAuditExportLink)
  | {
      readonly type: "end";
      readonly links: number;
      readonly checkpoints: number;
      readonly signingKeys: number;
    };

const hex64 = /^[0-9a-f]{64}$/u;
const seqPattern = /^[1-9][0-9]{0,18}$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/u;

function only(entry: Record<string, unknown>, keys: readonly string[]): void {
  const allowed = new Set(keys);
  if (Object.keys(entry).some((key) => !allowed.has(key))) {
    throw new SecurityAuditFormatError("export-line-invalid");
  }
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new SecurityAuditFormatError("export-line-invalid");
  }
  return value;
}

/** Parses one line of an export. Strict: unknown fields and wrong types are refused. */
export function parseSecurityAuditExportLine(line: string): SecurityAuditExportLine {
  if (Buffer.byteLength(line, "utf8") > SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES) {
    throw new SecurityAuditFormatError("export-line-too-large");
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new SecurityAuditFormatError("export-line-invalid");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SecurityAuditFormatError("export-line-invalid");
  }
  const entry = value as Record<string, unknown>;
  const { type, ...rest } = entry;
  switch (type) {
    case "header": {
      only(entry, ["type", "format", "chain", "installationId", "exportedAt", "head"]);
      if (entry.format !== SECURITY_AUDIT_EXPORT_FORMAT) {
        throw new SecurityAuditFormatError("export-format");
      }
      if (
        entry.chain !== SECURITY_AUDIT_CHAIN_VERSION ||
        !isSecurityAuditInstallationId(entry.installationId) ||
        typeof entry.exportedAt !== "string" ||
        !timePattern.test(entry.exportedAt) ||
        !(entry.head === null || (typeof entry.head === "string" && seqPattern.test(entry.head)))
      ) {
        throw new SecurityAuditFormatError("export-line-invalid");
      }
      return Object.freeze({
        type: "header",
        installationId: entry.installationId,
        exportedAt: entry.exportedAt,
        head: entry.head as string | null,
      });
    }
    case "signing-key":
      return Object.freeze({ type: "signing-key", ...parseSecurityAuditSigningKey(rest) });
    case "checkpoint":
      return Object.freeze({ type: "checkpoint", ...parseSecurityAuditCheckpoint(rest) });
    case "link": {
      only(entry, [
        "type",
        "seq",
        "recordId",
        "retentionClass",
        "occurredAt",
        "sealedAt",
        "recordHash",
        "prevLinkHash",
        "linkHash",
        "record",
      ]);
      const record = entry.record;
      if (
        typeof entry.seq !== "string" ||
        !seqPattern.test(entry.seq) ||
        typeof entry.recordId !== "string" ||
        !uuidPattern.test(entry.recordId) ||
        typeof entry.retentionClass !== "string" ||
        entry.retentionClass.length > 32 ||
        typeof entry.occurredAt !== "string" ||
        !timePattern.test(entry.occurredAt) ||
        typeof entry.sealedAt !== "string" ||
        !timePattern.test(entry.sealedAt) ||
        typeof entry.recordHash !== "string" ||
        !hex64.test(entry.recordHash) ||
        typeof entry.prevLinkHash !== "string" ||
        !hex64.test(entry.prevLinkHash) ||
        typeof entry.linkHash !== "string" ||
        !hex64.test(entry.linkHash) ||
        !(record === null || (typeof record === "object" && !Array.isArray(record)))
      ) {
        throw new SecurityAuditFormatError("export-line-invalid");
      }
      return Object.freeze({
        type: "link",
        seq: entry.seq,
        recordId: entry.recordId,
        retentionClass: entry.retentionClass,
        occurredAt: entry.occurredAt,
        sealedAt: entry.sealedAt,
        recordHash: entry.recordHash,
        prevLinkHash: entry.prevLinkHash,
        linkHash: entry.linkHash,
        record: record as Readonly<Record<string, unknown>> | null,
      });
    }
    case "end":
      only(entry, ["type", "links", "checkpoints", "signingKeys"]);
      return Object.freeze({
        type: "end",
        links: count(entry.links),
        checkpoints: count(entry.checkpoints),
        signingKeys: count(entry.signingKeys),
      });
    default:
      throw new SecurityAuditFormatError("export-line-invalid");
  }
}

/**
 * Serializes one export line: plain JSON, one line, newline-terminated. `JSON.stringify` leaves
 * U+2028 and U+2029 raw, and some line readers end a line at them, so they are written as their JSON
 * escapes, `\u2028` and `\u2029` (#274). The escapes are representation only: they parse to the same
 * string, so the record, its canonical form, and its hash are unchanged, and an export written before
 * them, holding them raw, still verifies (`./export-lines.ts`). They can stand only inside strings:
 * JSON has no other place for a character.
 */
export function serializeSecurityAuditExportLine(line: SecurityAuditExportLine): string {
  const text = JSON.stringify(
    line.type === "header"
      ? {
          type: "header",
          format: SECURITY_AUDIT_EXPORT_FORMAT,
          chain: SECURITY_AUDIT_CHAIN_VERSION,
          installationId: line.installationId,
          exportedAt: line.exportedAt,
          head: line.head,
        }
      : line,
  ).replace(/[\u2028\u2029]/gu, (separator) => (separator === "\u2028" ? "\\u2028" : "\\u2029"));
  // Measured as written: each escape is three bytes longer than the character it stands for.
  if (Buffer.byteLength(text, "utf8") > SECURITY_AUDIT_EXPORT_MAX_LINE_BYTES) {
    throw new SecurityAuditFormatError("export-line-too-large");
  }
  return `${text}\n`;
}
