import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

/**
 * The installation's database roles (ADR 0084 §1, decision D2): every role is named after the
 * database it serves, `<database>_<purpose>`, so two installations sharing one PostgreSQL cluster
 * never share a role.
 *
 * Three are provisioned:
 * - `owner`, which `pnpm migrations:apply` uses, with the host operator's commands that change what
 *   the runtime role may not (account status, ADR 0088; permission-record recovery, ADR 0089), and
 *   which owns schema `public` and everything in it (P1a);
 * - `runtime`, which the API, Doctor, and the operator commands that do DML use, and which owns
 *   nothing (P1a);
 * - `sealer`, which only the audit worker uses, to seal the chain and record checkpoints, and which
 *   owns nothing (P4).
 *
 * A fourth, `backup` (ADR 0102 §6, slice S1a), is provisioned when the installation has its
 * credential: read-only, through one membership of `pg_read_all_data`, owning nothing. An
 * installation made by the installer always has it; an earlier one may not, and Doctor warns.
 *
 * Each installed module has a login of its own beside these (ADR 0153, `./module-roles.ts`).
 */
/** The roles every provisioned installation has. */
export type ProvisionedDatabaseRolePurpose = "owner" | "runtime" | "sealer";

export type DatabaseRolePurpose = ProvisionedDatabaseRolePurpose | "backup";

/** The roles every provisioned installation has. The backup role is provisioned only with its
 * credential (`BACKUP_DATABASE_ROLE_PURPOSE`). */
export const DATABASE_ROLE_PURPOSES: readonly ProvisionedDatabaseRolePurpose[] = Object.freeze([
  "owner",
  "runtime",
  "sealer",
]);

/** The read-only role backups run as (ADR 0102 §6). */
export const BACKUP_DATABASE_ROLE_PURPOSE: DatabaseRolePurpose = "backup";

/** PostgreSQL's identifier limit: `NAMEDATALEN - 1` bytes, counted in the server encoding (UTF-8). */
export const POSTGRES_IDENTIFIER_MAX_BYTES = 63;

export type DatabaseRoleErrorCode =
  | "DATABASE_ROLE_DATABASE_NAME_INVALID"
  | "DATABASE_ROLE_MODULE_INVALID"
  | "DATABASE_ROLE_PASSWORD_INVALID"
  | "DATABASE_ROLE_SECRET_INVALID"
  | "DATABASE_ROLE_SECRET_MISSING"
  | "DATABASE_ROLE_SQL_VALUE_INVALID";

export class DatabaseRoleError extends Error {
  readonly code: DatabaseRoleErrorCode;

  constructor(code: DatabaseRoleErrorCode, message: string) {
    super(message);
    this.name = "DatabaseRoleError";
    this.code = code;
    // No cause, no value: a database name or password never reaches a message or a stack.
    this.stack = `${this.name}: ${this.message}`;
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function utf8Length(value: string): number {
  return encoder.encode(value).length;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it rejects.
const controlCharacters = /[\u0000-\u001f\u007f]/u;

/**
 * A database name a role can be derived from: 1 to 63 UTF-8 bytes, well-formed, and free of control
 * characters (NUL can never be part of a PostgreSQL identifier, and the others have no legitimate
 * use in one). Anything else is refused, never repaired.
 */
export function assertDatabaseName(databaseName: unknown): string {
  if (
    typeof databaseName !== "string" ||
    databaseName.length === 0 ||
    !databaseName.isWellFormed() ||
    controlCharacters.test(databaseName) ||
    utf8Length(databaseName) > POSTGRES_IDENTIFIER_MAX_BYTES
  ) {
    throw new DatabaseRoleError(
      "DATABASE_ROLE_DATABASE_NAME_INVALID",
      "The database name cannot be used to name its roles.",
    );
  }
  return databaseName;
}

/** The longest prefix of `value` that fits in `maxBytes` UTF-8 bytes, never splitting a character. */
export function truncateUtf8(value: string, maxBytes: number): string {
  const bytes = encoder.encode(value);
  if (bytes.length <= maxBytes) {
    return value;
  }
  let end = maxBytes;
  // Back up over continuation bytes (10xxxxxx) to the start of the character that would be split.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return decoder.decode(bytes.subarray(0, end));
}

/**
 * The role for one purpose, derived from the database name alone (D2).
 *
 * - **Normally `<database>_<purpose>`**, e.g. `ekklesia_owner` and `ekklesia_runtime`.
 * - **A database name too long for that** is shortened, never left for PostgreSQL to truncate
 *   silently, and the shortened form carries the first eight hex digits of the full name's SHA-256:
 *   `<shortened>_<hash>_<purpose>`. Two long names that shorten to the same text therefore still get
 *   different roles.
 * - **No derivation can promise uniqueness against every role a cluster might already hold**, so
 *   provisioning also marks each role it creates with the full database name and refuses to adopt a
 *   role that carries another marker, or none (`createDatabaseProvisioningSql`). A collision is
 *   refused, never shared.
 */
export function databaseRoleName(databaseName: string, purpose: DatabaseRolePurpose): string {
  const database = assertDatabaseName(databaseName);
  const plain = `${database}_${purpose}`;
  if (utf8Length(plain) <= POSTGRES_IDENTIFIER_MAX_BYTES) {
    return plain;
  }
  const hash = createHash("sha256").update(database, "utf8").digest("hex").slice(0, 8);
  const tail = `_${hash}_${purpose}`;
  return `${truncateUtf8(database, POSTGRES_IDENTIFIER_MAX_BYTES - utf8Length(tail))}${tail}`;
}

export interface DatabaseRoleNames {
  readonly database: string;
  readonly owner: string;
  readonly runtime: string;
  readonly sealer: string;
  readonly backup: string;
}

export function databaseRoleNames(databaseName: string): DatabaseRoleNames {
  const database = assertDatabaseName(databaseName);
  return Object.freeze({
    database,
    owner: databaseRoleName(database, "owner"),
    runtime: databaseRoleName(database, "runtime"),
    sealer: databaseRoleName(database, "sealer"),
    backup: databaseRoleName(database, "backup"),
  });
}

/** What every marker starts with: how Ekklesia recognises a role as one of its own, this
 * installation's or another's. */
export const DATABASE_ROLE_MARKER_PREFIX = "ekklesia database role v1; ";

/**
 * The marker provisioning records on each role it creates (`COMMENT ON ROLE`). It names the full
 * database and the purpose, so a role is adopted again only by the installation that made it.
 */
export function databaseRoleMarker(databaseName: string, purpose: DatabaseRolePurpose): string {
  return `${DATABASE_ROLE_MARKER_PREFIX}purpose=${purpose}; database=${assertDatabaseName(databaseName)}`;
}

function assertSqlText(value: string): string {
  if (!value.isWellFormed() || value.includes("\u0000")) {
    throw new DatabaseRoleError(
      "DATABASE_ROLE_SQL_VALUE_INVALID",
      "A value cannot be written into SQL safely.",
    );
  }
  return value;
}

/** A double-quoted identifier, exactly as PostgreSQL's `quote_ident` would write it when quoting. */
export function sqlIdentifier(value: string): string {
  return `"${assertSqlText(value).replaceAll('"', '""')}"`;
}

/**
 * An escape-string literal, `E'…'`, with `\` and `'` doubled.
 *
 * Deliberately not a plain `'…'`: whether a backslash in a plain literal is an escape depends on
 * `standard_conforming_strings`, and in a multi-statement query PostgreSQL parses every statement
 * before it runs the first, so a `SET` in the same text cannot settle it. An `E'…'` literal means
 * the same thing under either setting.
 */
export function sqlLiteral(value: string): string {
  return `E'${assertSqlText(value).replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

/**
 * A dollar-quote tag not present anywhere in `body`, so the body can never end the quote early. The
 * check is a substring search over text Core generated itself; it is not a SQL parser.
 */
export function dollarQuoteTag(body: string, label: string): string {
  for (;;) {
    const tag = `$${label}_${randomBytes(8).toString("hex")}$`;
    if (!body.includes(tag)) {
      return tag;
    }
  }
}

/** SCRAM-SHA-256's iteration count, PostgreSQL's own default (`scram_iterations`). */
export const SCRAM_ITERATIONS = 4096;

/**
 * A password provisioning can turn into a verifier: printable ASCII, 16 to 1024 characters.
 *
 * Printable ASCII is what every generator Ekklesia ships produces, and it is exactly the range on
 * which SASLprep (RFC 4013), which PostgreSQL applies before hashing, changes nothing, so the
 * verifier computed here is the one the server would compute itself.
 */
export function assertProvisionablePassword(password: unknown): string {
  if (
    typeof password !== "string" ||
    password.length < 16 ||
    password.length > 1024 ||
    !/^[\x20-\x7e]+$/u.test(password)
  ) {
    throw new DatabaseRoleError(
      "DATABASE_ROLE_PASSWORD_INVALID",
      "A database role password must be 16 to 1024 printable ASCII characters.",
    );
  }
  return password;
}

function hmac(key: Buffer, text: string): Buffer {
  return createHmac("sha256", key).update(text, "utf8").digest();
}

/**
 * The SCRAM-SHA-256 verifier PostgreSQL stores for a password (RFC 5802, RFC 7677), computed here
 * so that provisioning never sends a clear-text password to the server, where it could reach a log:
 * `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`.
 *
 * The salt is random per call, so the same password yields a different verifier every time; both
 * authenticate the same password.
 */
export function scramSha256Verifier(password: string, salt: Buffer = randomBytes(16)): string {
  const checked = assertProvisionablePassword(password);
  const salted = pbkdf2Sync(checked, salt, SCRAM_ITERATIONS, 32, "sha256");
  const storedKey = createHash("sha256").update(hmac(salted, "Client Key")).digest();
  const serverKey = hmac(salted, "Server Key");
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}
