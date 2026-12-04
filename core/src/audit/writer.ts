import { isEkklesiaUserId, type ProtectionLevel } from "@ekklesia/contracts";
import { type SQL, sql } from "drizzle-orm";
import {
  type CoreSecurityAuditAction,
  SECURITY_AUDIT_ACTOR_KINDS,
  SECURITY_AUDIT_AUTHORITIES,
  SECURITY_AUDIT_OUTCOMES,
  type SecurityAuditActionDefinition,
  type SecurityAuditActorKind,
  type SecurityAuditAuthority,
  type SecurityAuditMetadataField,
  type SecurityAuditOutcome,
  securityAuditActionDefinition,
} from "./actions.js";
import { clientKindOf, clientNetworkOf } from "./client.js";
import { SecurityAuditError } from "./errors.js";

/**
 * Core's security audit writer (ADR 0080 §1, the service path). It exposes **append only**: there is
 * no update, delete, or read path here (ADR 0080 §6, layer 1).
 *
 * A record is written in the caller's transaction, so it commits with the change it describes or
 * not at all: a grant whose record cannot be written is not created (ADR 0080 §5). The writer
 * validates the record against its action's schema before any SQL runs, and the database's one
 * append function validates the envelope again. Every failure is a fixed, sanitized
 * `SecurityAuditError`, never a driver message or a value.
 *
 * Core binds `source: "core"`. Nothing here takes a source, a module id, a category, an action
 * version, or a retention class from the caller: they come from the action's definition.
 */

export interface SecurityAuditActor {
  readonly kind: SecurityAuditActorKind;
  readonly id?: string | undefined;
}

export interface SecurityAuditRecordInput {
  readonly action: CoreSecurityAuditAction;
  /** Defaults to `succeeded`. A `refused` or `failed` outcome needs a `reasonCode`. */
  readonly outcome?: SecurityAuditOutcome;
  readonly reasonCode?: string | undefined;
  readonly actor: SecurityAuditActor;
  readonly authority?: SecurityAuditAuthority | undefined;
  /** The session **row id**, never a session token (ADR 0080 §2). */
  readonly actorSessionId?: string | undefined;
  readonly operatorLabel?:
    | { readonly label?: string | undefined; readonly systemUser?: string | undefined }
    | undefined;
  readonly targetId?: string | undefined;
  readonly subjectAccountId?: string | undefined;
  readonly permissionId?: string | undefined;
  readonly scope?: string | null | undefined;
  readonly protectionLevel?: ProtectionLevel | undefined;
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined;
  readonly correlationId?: string | undefined;
  readonly causedBy?: string | undefined;
  /** For a producer that can repeat a step after a crash: the second append is a no-op (§5). */
  readonly idempotencyKey?: string | undefined;
  /**
   * The client, as the API saw it: the **trusted** client address (ADR 0017) and the user-agent
   * header. Neither is stored: the writer keeps only the address's /24 or /56 network and a short
   * browser and platform family (ADR 0080 §2).
   */
  readonly client?:
    | { readonly address?: string | undefined; readonly userAgent?: string | undefined }
    | undefined;
}

/**
 * What a service knows about the request or run an action came from (ADR 0080 §2): its correlation
 * id, the acting session's row id, and the client. A service passes it through to its record
 * unchanged; every field is optional, because a CLI run has no session or client.
 */
export interface SecurityAuditRequestContext {
  readonly correlationId?: string | undefined;
  readonly actorSessionId?: string | undefined;
  readonly client?: SecurityAuditRecordInput["client"];
}

/** The context's fields, for spreading into a record input. */
export function securityAuditContextFields(
  context: SecurityAuditRequestContext | undefined,
): Pick<SecurityAuditRecordInput, "correlationId" | "actorSessionId" | "client"> {
  if (context === undefined) {
    return {};
  }
  return {
    ...(context.correlationId === undefined ? {} : { correlationId: context.correlationId }),
    ...(context.actorSessionId === undefined ? {} : { actorSessionId: context.actorSessionId }),
    ...(context.client === undefined ? {} : { client: context.client }),
  };
}

/** The envelope the append function receives: ADR 0080 §2, without the fields it assigns itself. */
export type SecurityAuditEnvelope = Readonly<Record<string, unknown>>;

function invalid(): never {
  throw new SecurityAuditError("SECURITY_AUDIT_RECORD_INVALID");
}

/**
 * **The shared rule** for every identifier field outside the Account domain (below): the identifiers
 * Core mints and the keys it builds, never free text (ADR 0080 §4). ADR 0099 decision 4 keeps it byte
 * for byte for non-Account actors, `actorSessionId`, `permissionId`, `idempotencyKey`, targets of
 * every other kind, and every metadata `identifier`.
 */
const identifierPattern = /^[A-Za-z0-9._:@/-]{1,200}$/u;
const reasonCodePattern = /^[a-z][a-z0-9-]{0,63}$/u;
const correlationPattern = /^[A-Za-z0-9._:-]{1,64}$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const metadataKeyPattern = /^[a-z][A-Za-z0-9]{0,63}$/u;

function identifier(value: unknown): string {
  if (typeof value !== "string" || !identifierPattern.test(value)) {
    invalid();
  }
  return value;
}

function optionalIdentifier(value: unknown): string | undefined {
  return value === undefined ? undefined : identifier(value);
}

/**
 * **The Account identifier domain** (ADR 0099 decisions 2 and 3, reconciled by ADR 0100 decision 6):
 * a value that names an Account follows that Account's own contract, `isEkklesiaUserId`, and nothing
 * else: a string, well-formed, without U+0000, of 1 to 128 code points. It is recorded exactly as
 * given, or refused; nothing is trimmed, normalized, case-folded, encoded, or replaced. Whether the
 * Account exists doesn't matter: audit history outlives Accounts.
 *
 * It applies to exactly three fields, and every other identifier keeps the shared rule above:
 * - `actor.id` when the actor's kind is `account`;
 * - `subjectAccountId`;
 * - `target.id` when the action's **registered** target kind is `account`, never a caller's claim.
 *
 * A valid identifier is not thereby safe in a URL path segment, a terminal line, or a shell argument:
 * each carries it by its own rules (ADR 0097 §5, ADR 0099 decisions 7 and 8).
 */
function optionalAccountIdentifier(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isEkklesiaUserId(value)) {
    invalid();
  }
  return value;
}

/**
 * The longest bounded text a record holds: a scope, or an operator label (the records' CHECK holds
 * them to the same length). A store whose change records a scope refuses a longer one before it
 * writes anything, rather than failing the record (#253).
 */
export const SECURITY_AUDIT_TEXT_MAX_LENGTH = 200;

/**
 * A stored source's scope as its change's record may hold it (#253): the scope itself, or nothing
 * when it is longer than a record holds. Never truncated. Creating a source with such a scope is
 * refused, but one written before that refusal existed must still be revocable: its record then
 * names the source by its id alone, and the source's own row keeps the scope. Measured as the
 * envelope measures it.
 */
export function recordableScope(scope: string | null | undefined): string | undefined {
  return typeof scope === "string" && scope.length <= SECURITY_AUDIT_TEXT_MAX_LENGTH
    ? scope
    : undefined;
}

function boundedText(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > SECURITY_AUDIT_TEXT_MAX_LENGTH
  ) {
    invalid();
  }
  return value;
}

function metadataValue(
  field: SecurityAuditMetadataField,
  value: unknown,
): string | number | boolean {
  switch (field.kind) {
    case "identifier":
      return identifier(value);
    case "count":
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        invalid();
      }
      return value;
    case "boolean":
      if (typeof value !== "boolean") {
        invalid();
      }
      return value;
    case "enum":
      if (typeof value !== "string" || !field.values.includes(value)) {
        invalid();
      }
      return value;
  }
}

/** Exactly the action's declared metadata: no undeclared key, every required key present. */
function checkMetadata(
  definition: SecurityAuditActionDefinition,
  metadata: Readonly<Record<string, unknown>> | undefined,
  outcome: SecurityAuditOutcome,
): Record<string, string | number | boolean> {
  const given = metadata ?? {};
  if (typeof given !== "object" || given === null || Array.isArray(given)) {
    invalid();
  }
  const checked: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(definition.metadata, key) || !metadataKeyPattern.test(key)) {
      invalid();
    }
  }
  for (const [key, field] of Object.entries(definition.metadata)) {
    const value = (given as Record<string, unknown>)[key];
    if (value === undefined) {
      if (
        field.optional !== true &&
        !(field.optional === "unless-succeeded" && outcome !== "succeeded")
      ) {
        invalid();
      }
      continue;
    }
    checked[key] = metadataValue(field, value);
  }
  return checked;
}

/**
 * Validates a record against its action's definition and builds the envelope the append function
 * receives. Pure: no I/O. Throws `SECURITY_AUDIT_RECORD_INVALID`.
 */
export function buildSecurityAuditEnvelope(input: SecurityAuditRecordInput): SecurityAuditEnvelope {
  if (typeof input !== "object" || input === null) {
    invalid();
  }
  for (const key of Object.keys(input)) {
    if (!inputFields.has(key)) {
      // Includes `justification`: none is accepted until ADR 0081 can seal it (plan task 52).
      invalid();
    }
  }
  const definition = securityAuditActionDefinition(input.action);
  if (definition === undefined) {
    invalid();
  }
  const outcome = input.outcome ?? "succeeded";
  if (!SECURITY_AUDIT_OUTCOMES.includes(outcome)) {
    invalid();
  }
  if (
    outcome === "succeeded"
      ? input.reasonCode !== undefined
      : !reasonCodePattern.test(input.reasonCode ?? "")
  ) {
    invalid();
  }
  const actor = input.actor;
  if (
    typeof actor !== "object" ||
    actor === null ||
    Object.keys(actor).some((key) => key !== "kind" && key !== "id") ||
    !SECURITY_AUDIT_ACTOR_KINDS.includes(actor.kind)
  ) {
    invalid();
  }
  if (input.authority !== undefined && !SECURITY_AUDIT_AUTHORITIES.includes(input.authority)) {
    invalid();
  }
  if (input.operatorLabel !== undefined && actor.kind !== "operator") {
    invalid();
  }
  // `required` binds a record of something that happened; a refusal may come before either is known.
  const fieldAllowed = (
    rule: "required" | "optional" | "none" | "refusal",
    present: boolean,
  ): boolean =>
    rule === "none"
      ? !present
      : rule === "refusal"
        ? !present || outcome !== "succeeded"
        : rule === "required" && outcome === "succeeded"
          ? present
          : true;
  if (!fieldAllowed(definition.subjectAccount, input.subjectAccountId !== undefined)) {
    invalid();
  }
  if (!fieldAllowed(definition.permission, input.permissionId !== undefined)) {
    invalid();
  }
  if (definition.targetKind === null && input.targetId !== undefined) {
    invalid();
  }
  const client = input.client;
  if (
    client !== undefined &&
    (typeof client !== "object" ||
      client === null ||
      Object.keys(client).some((key) => key !== "address" && key !== "userAgent") ||
      (client.address !== undefined && typeof client.address !== "string") ||
      (client.userAgent !== undefined && typeof client.userAgent !== "string"))
  ) {
    invalid();
  }
  if (input.correlationId !== undefined && !correlationPattern.test(input.correlationId)) {
    invalid();
  }
  if (input.causedBy !== undefined && !uuidPattern.test(input.causedBy)) {
    invalid();
  }
  const scope = input.scope ?? undefined;
  return Object.freeze({
    source: "core",
    category: definition.category,
    action: definition.action,
    actionVersion: definition.actionVersion,
    outcome,
    reasonCode: input.reasonCode,
    actor: {
      kind: actor.kind,
      id:
        actor.kind === "account"
          ? optionalAccountIdentifier(actor.id)
          : optionalIdentifier(actor.id),
    },
    authority: input.authority,
    actorSessionId: optionalIdentifier(input.actorSessionId),
    operatorLabel:
      input.operatorLabel === undefined
        ? undefined
        : {
            label: boundedText(input.operatorLabel.label),
            systemUser: boundedText(input.operatorLabel.systemUser),
          },
    target:
      definition.targetKind === null
        ? undefined
        : {
            kind: definition.targetKind,
            id:
              definition.targetKind === "account"
                ? optionalAccountIdentifier(input.targetId)
                : optionalIdentifier(input.targetId),
          },
    subjectAccountId: optionalAccountIdentifier(input.subjectAccountId),
    permissionId: optionalIdentifier(input.permissionId),
    scope: scope === undefined ? undefined : boundedText(scope),
    protectionLevel: input.protectionLevel,
    metadata: checkMetadata(definition, input.metadata, outcome),
    correlationId: input.correlationId,
    causedBy: input.causedBy,
    clientNetwork: clientNetworkOf(client?.address),
    // Bounded by construction: a family name, never the header.
    clientKind: clientKindOf(client?.userAgent),
    retentionClass: definition.retentionClass,
    idempotencyKey: optionalIdentifier(input.idempotencyKey),
  });
}

const inputFields: ReadonlySet<string> = new Set([
  "action",
  "outcome",
  "reasonCode",
  "actor",
  "authority",
  "actorSessionId",
  "operatorLabel",
  "targetId",
  "subjectAccountId",
  "permissionId",
  "scope",
  "protectionLevel",
  "metadata",
  "correlationId",
  "causedBy",
  "idempotencyKey",
  "client",
]);

/** `JSON.stringify` drops `undefined` members, so absent fields never reach the append function. */
function envelopeJson(envelope: SecurityAuditEnvelope): string {
  return JSON.stringify(envelope);
}

/** Anything that runs a Drizzle `SQL` query in the caller's transaction: a Drizzle `tx`. */
export interface SecurityAuditDrizzleExecutor {
  execute(query: SQL): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

/** Anything that runs a parameterized query in the caller's transaction: a `pg` client. */
export interface SecurityAuditQueryable {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

/** The transaction's list of described changes so far (ADR 0080 §5), as SQL. */
const DESCRIBED_SQL_CURRENT =
  "coalesce(nullif(current_setting('ekklesia.audit_described', true), ''), '[]')::jsonb";

/**
 * The change a record describes, for the capture triggers: its action, target, and subject, and,
 * when the record names them, its permission and the kind of change (`metadata.change`), so a
 * trigger can leave to it exactly the change it names (ADR 0087 §4): adding one permission to a role
 * describes that permission's row, not every row of the role. Only a succeeded record describes a
 * change; a refusal or failure changed nothing, so it lists none.
 */
function describedEntry(input: SecurityAuditRecordInput): string {
  if ((input.outcome ?? "succeeded") !== "succeeded") {
    return "[]";
  }
  const change = input.metadata?.change;
  return JSON.stringify([
    {
      action: input.action,
      ...(input.targetId === undefined ? {} : { target: input.targetId }),
      ...(input.subjectAccountId === undefined ? {} : { subject: input.subjectAccountId }),
      ...(input.permissionId === undefined ? {} : { permission: input.permissionId }),
      ...(typeof change === "string" ? { change } : {}),
      // The acting module, so the capture can tell which module described a change: a module's
      // relationship grant is described only by that module's own record (ADR 0096 §6).
      ...(input.actor.kind === "module" && typeof input.actor.id === "string"
        ? { module: input.actor.id }
        : {}),
    },
  ]);
}

function appendedId(rows: readonly Record<string, unknown>[]): string {
  const id = rows[0]?.id;
  if (typeof id !== "string" || !uuidPattern.test(id)) {
    throw new SecurityAuditError("SECURITY_AUDIT_APPEND_FAILED");
  }
  return id;
}

/**
 * Appends one record in the caller's Drizzle transaction and returns its id. If it cannot be
 * written, it throws, and the caller's transaction (the change itself) must fail with it.
 */
export async function appendSecurityAuditRecord(
  tx: SecurityAuditDrizzleExecutor,
  input: SecurityAuditRecordInput,
): Promise<string> {
  const envelope = buildSecurityAuditEnvelope(input);
  try {
    // Marks this transaction attributed and lists the change this record describes (ADR 0080 §5),
    // in the same statement: the capture triggers, deferred to commit, then stay silent about that
    // change, and only that change.
    const result = await tx.execute(
      sql`SELECT set_config('ekklesia.audit_attributed', 'on', true) AS attributed,
                 set_config('ekklesia.audit_described', (${sql.raw(DESCRIBED_SQL_CURRENT)} || ${describedEntry(input)}::jsonb)::text, true) AS described,
                 ekklesia_core_security_audit_append(${envelopeJson(envelope)}::jsonb)::text AS id`,
    );
    return appendedId(result.rows);
  } catch (error) {
    if (error instanceof SecurityAuditError) {
      throw error;
    }
    throw new SecurityAuditError("SECURITY_AUDIT_APPEND_FAILED");
  }
}

/** The same, on a `pg` client inside a transaction the caller owns. */
export async function appendSecurityAuditRecordWith(
  client: SecurityAuditQueryable,
  input: SecurityAuditRecordInput,
): Promise<string> {
  const envelope = buildSecurityAuditEnvelope(input);
  try {
    const result = await client.query(
      `SELECT set_config('ekklesia.audit_attributed', 'on', true) AS attributed,
              set_config('ekklesia.audit_described', (${DESCRIBED_SQL_CURRENT} || $2::jsonb)::text, true) AS described,
              ekklesia_core_security_audit_append($1::jsonb)::text AS id`,
      [envelopeJson(envelope), describedEntry(input)],
    );
    return appendedId(result.rows);
  } catch (error) {
    if (error instanceof SecurityAuditError) {
      throw error;
    }
    throw new SecurityAuditError("SECURITY_AUDIT_APPEND_FAILED");
  }
}
