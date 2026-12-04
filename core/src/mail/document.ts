import { randomUUID } from "node:crypto";
import { createMailProviderConfig, MailConfigError, type MailProviderConfig } from "./config.js";

/**
 * The Dashboard mail document and the staged change beside it (ADR 0102 §10, option M1; ADR 0107).
 *
 * `mail.json` holds the relay, port, security mode, credentials, sender and greeting name together,
 * and is the only place Dashboard mail's destination and credentials ever live: never PostgreSQL.
 * `mail.json.pending` holds one staged change while the transition protocol carries it through.
 *
 * Both are parsed strictly: an unknown field, a wrong type, or a value the mail validator refuses
 * makes the whole document invalid, and the error names only a fixed code, never a value.
 */

export const MAIL_DOCUMENT_FORMAT = 1;
/** Far above any real document (a few hundred bytes), and small enough to read in one go. */
export const MAIL_DOCUMENT_MAX_BYTES = 16 * 1024;

/** The two modes Dashboard mail may use. `plaintext` is refused in every environment (ADR 0102 §10). */
export const DASHBOARD_MAIL_SECURITY_MODES = ["starttls", "implicit-tls"] as const;
export type DashboardMailSecurityMode = (typeof DASHBOARD_MAIL_SECURITY_MODES)[number];

/** The settings themselves, as the document stores them. */
export interface MailSettings {
  readonly host: string;
  readonly port: number;
  readonly security: DashboardMailSecurityMode;
  readonly username?: string;
  readonly password?: string;
  readonly fromAddress: string;
  readonly fromName?: string;
  readonly heloName?: string;
}

export interface MailDocument {
  /** The random id of the change that wrote this document. */
  readonly revision: string;
  readonly settings: MailSettings;
}

export type MailChangeKind = "configure" | "update" | "clear" | "confirm";

/** What the pending change saves about the database that holds its intent (ADR 0107, D3). */
export interface MailDatabaseIdentity {
  /** `pg_control_system().system_identifier`, as decimal text. */
  readonly systemIdentifier: string;
  /** `pg_control_checkpoint().timeline_id`. */
  readonly timeline: number;
  /** The database's oid. */
  readonly databaseOid: number;
}

export interface MailPendingChange {
  /** The change's random id. For anything but a clear, it is also the new document's revision. */
  readonly changeId: string;
  /** The revision this change replaces, or `null` when there was no document. */
  readonly fromRevision: string | null;
  readonly kind: MailChangeKind;
  /** The complete new settings, or `null` for a clear. */
  readonly target: MailSettings | null;
  /** The intent's transaction id, saved before COMMIT is sent; absent until then. */
  readonly intentXid?: string;
  /** The database's identity, saved with the transaction id when PostgreSQL could report it. */
  readonly database?: MailDatabaseIdentity;
}

export type MailDocumentErrorCode = "MAIL_DOCUMENT_INVALID" | "MAIL_PENDING_INVALID";

const mailDocumentMessages: Readonly<Record<MailDocumentErrorCode, string>> = Object.freeze({
  MAIL_DOCUMENT_INVALID: "The Dashboard mail document is not valid.",
  MAIL_PENDING_INVALID: "The pending Dashboard mail change is not valid.",
});

/** A fixed code and message, and nothing from the document. */
export class MailDocumentError extends Error {
  readonly code: MailDocumentErrorCode;

  constructor(code: MailDocumentErrorCode) {
    super(mailDocumentMessages[code]);
    this.name = "MailDocumentError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

const REVISION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** A new random revision or change id. Never derived from the document (ADR 0080 §4). */
export function newMailRevision(): string {
  return randomUUID();
}

export function isMailRevision(value: unknown): value is string {
  return typeof value === "string" && REVISION_PATTERN.test(value);
}

type Json = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Json, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

const SETTINGS_KEYS = [
  "host",
  "port",
  "security",
  "username",
  "password",
  "fromAddress",
  "fromName",
  "heloName",
] as const;

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/**
 * Validates settings as the mail validator does, with production rules whatever `NODE_ENV` says, so
 * a document can never carry plaintext. Returns them normalized, or `undefined`.
 */
function parseSettings(value: unknown): MailSettings | undefined {
  if (!isObject(value) || !onlyKeys(value, SETTINGS_KEYS)) {
    return undefined;
  }
  const { host, port, security, username, password, fromAddress, fromName, heloName } = value;
  if (
    typeof host !== "string" ||
    typeof port !== "number" ||
    typeof security !== "string" ||
    !(DASHBOARD_MAIL_SECURITY_MODES as readonly string[]).includes(security) ||
    typeof fromAddress !== "string" ||
    !optionalString(username) ||
    !optionalString(password) ||
    !optionalString(fromName) ||
    !optionalString(heloName)
  ) {
    return undefined;
  }
  try {
    const config = createMailProviderConfig(
      { fromAddress, fromName, heloName, host, password, port, security, username },
      { environment: "production" },
    );
    if (config === undefined || config.port !== port || config.host !== host) {
      return undefined;
    }
    return settingsFromConfig(config);
  } catch (error) {
    if (error instanceof MailConfigError) {
      return undefined;
    }
    throw error;
  }
}

function settingsFromConfig(config: MailProviderConfig): MailSettings {
  return Object.freeze({
    fromAddress: config.fromAddress,
    host: config.host,
    port: config.port,
    security: config.security as DashboardMailSecurityMode,
    ...(config.fromName === undefined ? {} : { fromName: config.fromName }),
    ...(config.heloName === undefined ? {} : { heloName: config.heloName }),
    ...(config.username === undefined ? {} : { username: config.username }),
    ...(config.password === undefined ? {} : { password: config.password }),
  });
}

/**
 * Validates settings a caller supplies (the API's PUT, through the store), returning them normalized
 * or throwing the mail validator's own `MailConfigError`. `plaintext` is refused here too.
 */
export function validateMailSettings(input: {
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly security?: string | undefined;
  readonly username?: string | undefined;
  readonly password?: string | undefined;
  readonly fromAddress?: string | undefined;
  readonly fromName?: string | undefined;
  readonly heloName?: string | undefined;
}): MailSettings {
  if (input.security === "plaintext") {
    throw new MailConfigError("MAIL_SECURITY_INSECURE_IN_PRODUCTION");
  }
  const config = createMailProviderConfig(input, { environment: "production" });
  if (config === undefined) {
    throw new MailConfigError("MAIL_HOST_INVALID");
  }
  return settingsFromConfig(config);
}

/** The provider configuration a document's settings describe. */
export function mailSettingsConfig(settings: MailSettings): MailProviderConfig {
  const config = createMailProviderConfig(settings, { environment: "production" });
  if (config === undefined) {
    throw new MailDocumentError("MAIL_DOCUMENT_INVALID");
  }
  return config;
}

function parseJson(text: string, code: MailDocumentErrorCode): unknown {
  if (Buffer.byteLength(text, "utf8") > MAIL_DOCUMENT_MAX_BYTES) {
    throw new MailDocumentError(code);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new MailDocumentError(code);
  }
}

export function parseMailDocument(text: string): MailDocument {
  const value = parseJson(text, "MAIL_DOCUMENT_INVALID");
  if (
    !isObject(value) ||
    !onlyKeys(value, ["format", "revision", "settings"]) ||
    value.format !== MAIL_DOCUMENT_FORMAT ||
    !isMailRevision(value.revision)
  ) {
    throw new MailDocumentError("MAIL_DOCUMENT_INVALID");
  }
  const settings = parseSettings(value.settings);
  if (settings === undefined) {
    throw new MailDocumentError("MAIL_DOCUMENT_INVALID");
  }
  return Object.freeze({ revision: value.revision, settings });
}

export function serializeMailDocument(document: MailDocument): string {
  return `${JSON.stringify({
    format: MAIL_DOCUMENT_FORMAT,
    revision: document.revision,
    settings: document.settings,
  })}\n`;
}

const KINDS: readonly MailChangeKind[] = ["configure", "update", "clear", "confirm"];

function parseIdentity(value: unknown): MailDatabaseIdentity | undefined {
  if (
    !isObject(value) ||
    !onlyKeys(value, ["systemIdentifier", "timeline", "databaseOid"]) ||
    typeof value.systemIdentifier !== "string" ||
    !/^[0-9]{1,20}$/u.test(value.systemIdentifier) ||
    typeof value.timeline !== "number" ||
    !Number.isSafeInteger(value.timeline) ||
    typeof value.databaseOid !== "number" ||
    !Number.isSafeInteger(value.databaseOid)
  ) {
    return undefined;
  }
  return Object.freeze({
    databaseOid: value.databaseOid,
    systemIdentifier: value.systemIdentifier,
    timeline: value.timeline,
  });
}

export function parseMailPendingChange(text: string): MailPendingChange {
  const value = parseJson(text, "MAIL_PENDING_INVALID");
  const invalid = () => new MailDocumentError("MAIL_PENDING_INVALID");
  if (
    !isObject(value) ||
    !onlyKeys(value, [
      "format",
      "changeId",
      "fromRevision",
      "kind",
      "target",
      "database",
      "intentXid",
    ]) ||
    value.format !== MAIL_DOCUMENT_FORMAT ||
    !isMailRevision(value.changeId) ||
    !(value.fromRevision === null || isMailRevision(value.fromRevision)) ||
    typeof value.kind !== "string" ||
    !(KINDS as readonly string[]).includes(value.kind)
  ) {
    throw invalid();
  }
  const kind = value.kind as MailChangeKind;
  let target: MailSettings | null = null;
  if (kind === "clear") {
    if (value.target !== null) {
      throw invalid();
    }
  } else {
    const parsed = parseSettings(value.target);
    if (parsed === undefined) {
      throw invalid();
    }
    target = parsed;
  }
  // The transaction id is saved with the database's identity when PostgreSQL could report it. Without
  // the identity, the id is never asked about: reconciliation then relies on the records alone.
  let database: MailDatabaseIdentity | undefined;
  if (value.database !== undefined) {
    database = parseIdentity(value.database);
    if (database === undefined || value.intentXid === undefined) {
      throw invalid();
    }
  }
  if (
    value.intentXid !== undefined &&
    (typeof value.intentXid !== "string" || !/^[0-9]{1,20}$/u.test(value.intentXid))
  ) {
    throw invalid();
  }
  return Object.freeze({
    changeId: value.changeId,
    fromRevision: value.fromRevision,
    kind,
    target,
    ...(value.intentXid === undefined ? {} : { intentXid: value.intentXid as string }),
    ...(database === undefined ? {} : { database }),
  });
}

export function serializeMailPendingChange(change: MailPendingChange): string {
  return `${JSON.stringify({
    format: MAIL_DOCUMENT_FORMAT,
    changeId: change.changeId,
    fromRevision: change.fromRevision,
    kind: change.kind,
    target: change.target,
    ...(change.intentXid === undefined ? {} : { intentXid: change.intentXid }),
    ...(change.database === undefined ? {} : { database: change.database }),
  })}\n`;
}
