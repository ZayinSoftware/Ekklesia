import { ekklesiaUserIdReference, isEkklesiaUserId } from "@ekklesia/module-ui-sdk";
import { type EkklesiaHostConfig, resolveApiUrl } from "./host-protocol.js";
import { isModuleId, isPermissionId, isScopeTypeId } from "./namespaced-identifier.js";

/**
 * How the Dashboard's access pages reach the API (ADR 0097, Stage 2 tasks 19b and 19c): Your access,
 * Roles & Access, an Account's access, roles, and their dialogs; and Accounts, the directory and one
 * Account's details.
 *
 * Part of the shell's protocol boundary, beside `host-protocol.ts` and `auth-protocol.ts`: framework
 * free, touching no browser global, every URL resolved through {@link resolveApiUrl}, and every answer
 * parsed before a page sees it. It is a file of its own because these routes answer refusals the pages
 * must explain (ADR 0091 §7, ADR 0095 §5, ADR 0097 §3, §10), so a failure carries more than the host
 * protocol's coarse codes: {@link HostAccessError} carries the HTTP status, the server's code, and
 * only the fields design §8 P13 allows a page to show, `reason`, `permission`, the request id, and
 * `Retry-After`. Never a body, a URL, or a caught cause.
 *
 * **Privacy (design §8 P1).** An email address and a directory search text travel only in a request
 * body (`POST`), never in a URL, and nothing here logs, stores, or caches anything. Every request is `no-store` and carries
 * credentials, as the host protocol's do, and follows no redirect.
 */

/** The 19a routes and the existing management routes, as the server serves them. */
const PATHS = Object.freeze({
  accounts: "/api/v1/accounts",
  catalog: "/api/v1/permissions",
  encodedAccounts: "/api/v1/encoded-accounts",
  directory: "/api/v1/accounts/directory",
  displayNames: "/api/v1/accounts/display-names",
  grants: "/api/v1/grants",
  lookup: "/api/v1/accounts/lookup",
  ownAccess: "/api/v1/account/access",
  ownExplain: "/api/v1/account/access/explain",
  roleAssignments: "/api/v1/role-assignments",
  roles: "/api/v1/roles",
  reviews: "/api/v1/permission-reviews",
  scopeChoices: "/api/v1/scope-choices",
});

/** The two management permissions a scope choice can be asked for (ADR 0097 §8). */
export const ROLES_ASSIGN_PERMISSION = "core.authorization.roles.assign";
export const GRANTS_MANAGE_PERMISSION = "core.authorization.grants.manage";
export type ManagementPermission = typeof ROLES_ASSIGN_PERMISSION | typeof GRANTS_MANAGE_PERMISSION;

/** Permission, scope-type, and module ids, by the contract's grammars (`namespaced-identifier.ts`). */
export { isModuleId, isPermissionId, isScopeTypeId };

/**
 * An Account identifier, by the contract itself (ADR 0100 decision 1), from the browser SDK: any
 * well-formed text of 1 to 128 code points without U+0000, used exactly, never trimmed. An answer
 * holding a valid identifier is never refused for it (#280), whatever its characters.
 */
export function isAccountId(value: unknown): value is string {
  return isEkklesiaUserId(value);
}

/**
 * The API path of an Account route (ADR 0100 §8): `/api/v1/accounts/<id>` for a plain identifier,
 * `/api/v1/encoded-accounts/<encoded>` for any other, the one URL each has. `undefined` for a value
 * that isn't an identifier, which no request is made for.
 */
function accountApiPath(accountId: string, suffix = ""): string | undefined {
  if (!isAccountId(accountId)) {
    return undefined;
  }
  const reference = ekklesiaUserIdReference(accountId);
  return reference.form === "plain"
    ? `${PATHS.accounts}/${reference.value}${suffix}`
    : `${PATHS.encodedAccounts}/${reference.value}${suffix}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A role, assignment, or grant id: the server's own UUIDs. */
export function isRecordId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** The delegation refusal reasons (ADR 0091 §7). */
export const DELEGATION_REASONS = Object.freeze([
  "not-permitted",
  "not-held",
  "held-too-briefly",
  "administrative-scoped",
  "not-peer",
] as const);
export type DelegationReason = (typeof DELEGATION_REASONS)[number];

/** What a refused or failed request tells a page, and nothing more (design §8 P13). */
export interface AccessFailure {
  /** The HTTP status, or 0 when the API could not be reached at all. */
  readonly status: number;
  /** The server's code, or `HOST_REQUEST_FAILED` / `HOST_RESPONSE_INVALID`. */
  readonly code: string;
  readonly reason?: DelegationReason;
  /** A permission id the answer named, checked against the id grammar. */
  readonly permission?: string;
  /** The server's `X-Request-Id`, for the error's details. Readable in either topology (ADR 0098);
   * absent when missing or not a UUID. */
  readonly requestId?: string;
  /** Whole seconds from `Retry-After`, readable in either topology (ADR 0098); absent when missing
   * or malformed, and the page then says to try later without inventing a time. */
  readonly retryAfterSeconds?: number;
}

/**
 * A refused or failed access request. Its message is fixed and user-safe; pages phrase the failure
 * themselves from `failure` (`access-copy.ts`), never from a server body.
 */
export class HostAccessError extends Error {
  readonly failure: AccessFailure;

  constructor(failure: AccessFailure, options?: { readonly cause?: unknown }) {
    super("The request could not be completed.", options);
    this.name = "HostAccessError";
    this.failure = Object.freeze({ ...failure });
    this.stack = `${this.name}: ${this.message}`;
  }
}

/** Whether `error` was this page's own request being cancelled (a newer one, or the page left). */
export function isAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

const SERVER_CODE = /^[A-Z][A-Z0-9_]{1,63}$/u;

function failureFrom(response: Response, body: unknown): AccessFailure {
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const code = typeof record.code === "string" && SERVER_CODE.test(record.code) ? record.code : "";
  const reason = DELEGATION_REASONS.find((candidate) => candidate === record.reason);
  const requestId = response.headers.get("x-request-id");
  const retryAfter = response.headers.get("retry-after");
  const seconds = retryAfter !== null && /^\d{1,6}$/u.test(retryAfter) ? Number(retryAfter) : 0;
  return {
    code: code === "" ? "HOST_REQUEST_FAILED" : code,
    status: response.status,
    ...(reason === undefined ? {} : { reason }),
    ...(isPermissionId(record.permission) ? { permission: record.permission } : {}),
    ...(requestId !== null && UUID.test(requestId) ? { requestId } : {}),
    ...(seconds > 0 ? { retryAfterSeconds: seconds } : {}),
  };
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * One request. A `2xx` answers its JSON (or `undefined` for none); anything else throws a
 * {@link HostAccessError} built from the status, the body's few allowed fields, and two headers.
 */
async function request(
  config: EkklesiaHostConfig,
  method: Method,
  rootRelativePath: string,
  options: { readonly body?: unknown; readonly signal?: AbortSignal } = {},
): Promise<unknown> {
  const performRequest = config.fetch ?? fetch;
  const hasBody = method !== "GET" && method !== "DELETE";
  let response: Response;
  try {
    response = await performRequest(resolveApiUrl(config, rootRelativePath), {
      cache: "no-store",
      credentials: "include",
      headers: hasBody
        ? { accept: "application/json", "content-type": "application/json" }
        : { accept: "application/json" },
      method,
      redirect: "error",
      ...(hasBody ? { body: JSON.stringify(options.body ?? {}) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (isAbort(error)) {
      throw error;
    }
    throw new HostAccessError({ code: "HOST_REQUEST_FAILED", status: 0 }, { cause: error });
  }
  let payload: unknown;
  try {
    const text = await response.text();
    payload = text === "" ? undefined : (JSON.parse(text) as unknown);
  } catch (error) {
    if (isAbort(error)) {
      throw error;
    }
    payload = undefined;
    if (response.ok) {
      throw new HostAccessError({ code: "HOST_RESPONSE_INVALID", status: response.status });
    }
  }
  if (!response.ok) {
    throw new HostAccessError(failureFrom(response, payload));
  }
  return payload;
}

function invalid(): HostAccessError {
  return new HostAccessError({ code: "HOST_RESPONSE_INVALID", status: 200 });
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid();
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") {
    throw invalid();
  }
  return value;
}

function optionalText(value: unknown): string | undefined {
  return value === undefined ? undefined : text(value);
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function bool(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw invalid();
  }
  return value;
}

/** An ISO instant, as a `Date`. */
function instant(value: unknown): Date {
  const date = new Date(text(value));
  if (Number.isNaN(date.getTime())) {
    throw invalid();
  }
  return date;
}

function nullableInstant(value: unknown): Date | null {
  return value === null ? null : instant(value);
}

function list<T>(value: unknown, item: (entry: unknown) => T): readonly T[] {
  if (!Array.isArray(value)) {
    throw invalid();
  }
  return Object.freeze(value.map(item));
}

function permissionId(value: unknown): string {
  if (!isPermissionId(value)) {
    throw invalid();
  }
  return value;
}

function scopeTypeId(value: unknown): string {
  if (!isScopeTypeId(value)) {
    throw invalid();
  }
  return value;
}

// ----- Roles (ADR 0087, 0091) ---------------------------------------------------------------------

export interface HostRole {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly scopeType: string | null;
  readonly permissions: readonly string[];
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
}

function parseRole(value: unknown): HostRole {
  const role = record(value);
  if (!isRecordId(role.id)) {
    throw invalid();
  }
  return Object.freeze({
    archivedAt: nullableInstant(role.archivedAt),
    createdAt: instant(role.createdAt),
    description: text(role.description),
    id: role.id,
    name: text(role.name),
    permissions: list(role.permissions, permissionId),
    scopeType: role.scopeType === null ? null : scopeTypeId(role.scopeType),
  });
}

function roleOf(payload: unknown): HostRole {
  return parseRole(record(payload).role);
}

export async function listRoles(
  config: EkklesiaHostConfig,
  options: { readonly includeArchived: boolean; readonly signal?: AbortSignal },
): Promise<readonly HostRole[]> {
  const path = options.includeArchived ? `${PATHS.roles}?includeArchived=true` : PATHS.roles;
  const payload = await request(config, "GET", path, options);
  return list(record(payload).roles, parseRole);
}

function rolePath(roleId: string, suffix = ""): string {
  if (!isRecordId(roleId)) {
    throw new HostAccessError({ code: "ROLE_NOT_FOUND", status: 404 });
  }
  return `${PATHS.roles}/${roleId}${suffix}`;
}

export async function loadRole(
  config: EkklesiaHostConfig,
  roleId: string,
  signal?: AbortSignal,
): Promise<HostRole> {
  return roleOf(await request(config, "GET", rolePath(roleId), signal ? { signal } : {}));
}

export async function createRole(
  config: EkklesiaHostConfig,
  input: { readonly name: string; readonly description: string; readonly scopeType: string | null },
  signal?: AbortSignal,
): Promise<HostRole> {
  return roleOf(
    await request(config, "POST", PATHS.roles, {
      body: {
        name: input.name,
        ...(input.description === "" ? {} : { description: input.description }),
        ...(input.scopeType === null ? {} : { scopeType: input.scopeType }),
      },
      ...(signal ? { signal } : {}),
    }),
  );
}

export async function updateRole(
  config: EkklesiaHostConfig,
  roleId: string,
  change: { readonly name: string; readonly description: string },
  signal?: AbortSignal,
): Promise<HostRole> {
  return roleOf(
    await request(config, "PATCH", rolePath(roleId), {
      body: { description: change.description, name: change.name },
      ...(signal ? { signal } : {}),
    }),
  );
}

export async function addRolePermission(
  config: EkklesiaHostConfig,
  roleId: string,
  permission: string,
  signal?: AbortSignal,
): Promise<HostRole> {
  return roleOf(
    await request(config, "POST", rolePath(roleId, "/permissions"), {
      body: { permission: permissionId(permission) },
      ...(signal ? { signal } : {}),
    }),
  );
}

export async function removeRolePermission(
  config: EkklesiaHostConfig,
  roleId: string,
  permission: string,
  signal?: AbortSignal,
): Promise<HostRole> {
  return roleOf(
    await request(
      config,
      "DELETE",
      rolePath(roleId, `/permissions/${encodeURIComponent(permissionId(permission))}`),
      signal ? { signal } : {},
    ),
  );
}

export async function changeRoleScopeType(
  config: EkklesiaHostConfig,
  roleId: string,
  scopeType: string | null,
  signal?: AbortSignal,
): Promise<HostRole> {
  return roleOf(
    await request(config, "PUT", rolePath(roleId, "/scope-type"), {
      body: { scopeType: scopeType === null ? null : scopeTypeId(scopeType) },
      ...(signal ? { signal } : {}),
    }),
  );
}

export async function setRoleArchived(
  config: EkklesiaHostConfig,
  roleId: string,
  archived: boolean,
  signal?: AbortSignal,
): Promise<HostRole> {
  return roleOf(
    await request(config, "POST", rolePath(roleId, archived ? "/archive" : "/unarchive"), {
      body: {},
      ...(signal ? { signal } : {}),
    }),
  );
}

// ----- Assignments and direct grants (ADR 0091, 0095 §5) ---------------------------------------------

/** One row of an Account's roles or direct access, as a management listing returns it. `scope` is
 * kept for the requests that need it, and is never displayed (design §8 P8); `scopeLabel` is the
 * viewer's label for it, when the owning module shows one (ADR 0097 §8). */
interface ListedRow {
  readonly id: string;
  readonly scope: string | null;
  readonly scopeLabel?: string;
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface HostRoleAssignment extends ListedRow {
  readonly roleId: string;
}

export interface HostGrant extends ListedRow {
  readonly permission: string;
}

function listedRow(row: Record<string, unknown>): ListedRow {
  if (!isRecordId(row.id)) {
    throw invalid();
  }
  const scopeLabel = optionalText(row.scopeLabel);
  return {
    createdAt: instant(row.createdAt),
    expiresAt: nullableInstant(row.expiresAt),
    id: row.id,
    revokedAt: nullableInstant(row.revokedAt),
    scope: nullableText(row.scope),
    ...(scopeLabel === undefined ? {} : { scopeLabel }),
  };
}

function parseAssignment(value: unknown): HostRoleAssignment {
  const row = record(value);
  if (!isRecordId(row.roleId)) {
    throw invalid();
  }
  return Object.freeze({ ...listedRow(row), roleId: row.roleId });
}

function parseGrant(value: unknown): HostGrant {
  const row = record(value);
  return Object.freeze({ ...listedRow(row), permission: permissionId(row.permission) });
}

export interface HostPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

/** A listing's query (ADR 0100 §8): `userId` for a plain identifier, `encodedUserId` for any other,
 * exactly one. */
function listingPath(base: string, userId: string, cursor: string | undefined): string {
  if (!isAccountId(userId)) {
    throw new HostAccessError({ code: "INVALID_REQUEST", status: 400 });
  }
  const reference = ekklesiaUserIdReference(userId);
  const query = new URLSearchParams(
    reference.form === "plain" ? { userId: reference.value } : { encodedUserId: reference.value },
  );
  if (cursor !== undefined) {
    query.set("cursor", cursor);
  }
  return `${base}?${query.toString()}`;
}

export async function listRoleAssignments(
  config: EkklesiaHostConfig,
  userId: string,
  options: { readonly cursor?: string; readonly signal?: AbortSignal } = {},
): Promise<HostPage<HostRoleAssignment>> {
  const payload = record(
    await request(
      config,
      "GET",
      listingPath(PATHS.roleAssignments, userId, options.cursor),
      options,
    ),
  );
  return Object.freeze({
    items: list(payload.assignments, parseAssignment),
    nextCursor: nullableText(payload.nextCursor),
  });
}

export async function listGrants(
  config: EkklesiaHostConfig,
  userId: string,
  options: { readonly cursor?: string; readonly signal?: AbortSignal } = {},
): Promise<HostPage<HostGrant>> {
  const payload = record(
    await request(config, "GET", listingPath(PATHS.grants, userId, options.cursor), options),
  );
  return Object.freeze({
    items: list(payload.grants, parseGrant),
    nextCursor: nullableText(payload.nextCursor),
  });
}

/** An end the API accepts: a canonical UTC instant with milliseconds, or `null` for none. */
function expiryBody(expiresAt: Date | null): string | null {
  return expiresAt === null ? null : expiresAt.toISOString();
}

export async function assignRole(
  config: EkklesiaHostConfig,
  input: {
    readonly userId: string;
    readonly roleId: string;
    readonly scope: string | null;
    readonly expiresAt: Date | null;
  },
  signal?: AbortSignal,
): Promise<HostRoleAssignment> {
  const payload = await request(config, "POST", PATHS.roleAssignments, {
    body: {
      roleId: input.roleId,
      userId: input.userId,
      ...(input.scope === null ? {} : { scope: input.scope }),
      ...(input.expiresAt === null ? {} : { expiresAt: expiryBody(input.expiresAt) }),
    },
    ...(signal ? { signal } : {}),
  });
  return parseAssignment(record(payload).assignment);
}

function rowPath(base: string, id: string, suffix: string): string {
  if (!isRecordId(id)) {
    throw new HostAccessError({ code: "HOST_REQUEST_FAILED", status: 404 });
  }
  return `${base}/${id}${suffix}`;
}

export async function revokeRoleAssignment(
  config: EkklesiaHostConfig,
  assignmentId: string,
  signal?: AbortSignal,
): Promise<void> {
  await request(config, "POST", rowPath(PATHS.roleAssignments, assignmentId, "/revoke"), {
    body: {},
    ...(signal ? { signal } : {}),
  });
}

export async function changeRoleAssignmentExpiry(
  config: EkklesiaHostConfig,
  assignmentId: string,
  expiresAt: Date | null,
  signal?: AbortSignal,
): Promise<HostRoleAssignment> {
  const payload = await request(
    config,
    "PUT",
    rowPath(PATHS.roleAssignments, assignmentId, "/expiry"),
    { body: { expiresAt: expiryBody(expiresAt) }, ...(signal ? { signal } : {}) },
  );
  return parseAssignment(record(payload).assignment);
}

export async function giveGrant(
  config: EkklesiaHostConfig,
  input: {
    readonly userId: string;
    readonly permission: string;
    readonly scope: string | null;
    readonly expiresAt: Date | null;
  },
  signal?: AbortSignal,
): Promise<HostGrant> {
  const payload = await request(config, "POST", PATHS.grants, {
    body: {
      permission: permissionId(input.permission),
      subjectUserId: input.userId,
      ...(input.scope === null ? {} : { scope: input.scope }),
      ...(input.expiresAt === null ? {} : { expiresAt: expiryBody(input.expiresAt) }),
    },
    ...(signal ? { signal } : {}),
  });
  return parseGrant(record(payload).grant);
}

export async function revokeGrant(
  config: EkklesiaHostConfig,
  grantId: string,
  signal?: AbortSignal,
): Promise<void> {
  await request(config, "POST", rowPath(PATHS.grants, grantId, "/revoke"), {
    body: {},
    ...(signal ? { signal } : {}),
  });
}

export async function changeGrantExpiry(
  config: EkklesiaHostConfig,
  grantId: string,
  expiresAt: Date | null,
  signal?: AbortSignal,
): Promise<HostGrant> {
  const payload = await request(config, "PUT", rowPath(PATHS.grants, grantId, "/expiry"), {
    body: { expiresAt: expiryBody(expiresAt) },
    ...(signal ? { signal } : {}),
  });
  return parseGrant(record(payload).grant);
}

// ----- Effective access (ADR 0092, 0095 §7) -------------------------------------------------------

/** How a scope is shown (ADR 0095 §7): none (unscoped); to the Account itself, its own id with its
 * label when the module shows one; to anyone else, a label or hidden. */
export type HostAccessScope =
  | { readonly kind: "none" }
  | { readonly kind: "own"; readonly id: string; readonly label?: string }
  | { readonly kind: "labelled"; readonly label: string }
  | { readonly kind: "hidden" };

export interface HostAccessSource {
  readonly kind: string;
  readonly roleId?: string;
  readonly roleName?: string;
  readonly includedBy?: string;
  readonly scope: HostAccessScope;
  readonly expiresAt: Date | null;
}

export interface HostAccessNearMiss extends HostAccessSource {
  readonly why: string;
}

export interface HostPermissionAccess {
  readonly permission: string;
  readonly description: string | null;
  readonly registered: boolean;
  readonly allowed: boolean;
  readonly outcome: string;
  readonly baseline: string | null;
  readonly sources: readonly HostAccessSource[];
  readonly nearMisses: readonly HostAccessNearMiss[];
}

export interface HostEffectiveAccess {
  readonly userId: string;
  readonly deactivated: boolean;
  readonly permissions: readonly HostPermissionAccess[];
}

function parseScope(value: unknown): HostAccessScope {
  if (value === null) {
    return Object.freeze({ kind: "none" as const });
  }
  const scope = record(value);
  if (scope.hidden === true) {
    return Object.freeze({ kind: "hidden" as const });
  }
  if (scope.id !== undefined) {
    const label = optionalText(scope.label);
    return Object.freeze({
      id: text(scope.id),
      kind: "own" as const,
      ...(label === undefined ? {} : { label }),
    });
  }
  return Object.freeze({ kind: "labelled" as const, label: text(scope.label) });
}

function parseSource(value: unknown): HostAccessSource {
  const source = record(value);
  const roleName = optionalText(source.roleName);
  return Object.freeze({
    expiresAt: nullableInstant(source.expiresAt),
    kind: text(source.kind),
    scope: parseScope(source.scope),
    ...(isRecordId(source.roleId) ? { roleId: source.roleId } : {}),
    ...(roleName === undefined ? {} : { roleName }),
    ...(isPermissionId(source.includedBy) ? { includedBy: source.includedBy } : {}),
  });
}

function parseNearMiss(value: unknown): HostAccessNearMiss {
  return Object.freeze({ ...parseSource(value), why: text(record(value).why) });
}

function parsePermissionAccess(value: unknown): HostPermissionAccess {
  const entry = record(value);
  return Object.freeze({
    allowed: bool(entry.allowed),
    baseline: nullableText(entry.baseline),
    description: nullableText(entry.description),
    nearMisses: list(entry.nearMisses, parseNearMiss),
    outcome: text(entry.outcome),
    permission: permissionId(entry.permission),
    registered: bool(entry.registered),
    sources: list(entry.sources, parseSource),
  });
}

function parseEffectiveAccess(value: unknown): HostEffectiveAccess {
  const access = record(record(value).access);
  return Object.freeze({
    deactivated: bool(access.deactivated),
    permissions: list(access.permissions, parsePermissionAccess),
    userId: text(access.userId),
  });
}

/** The signed-in Account's own access (ADR 0092 §2). Not recorded. */
export async function loadOwnAccess(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<HostEffectiveAccess> {
  return parseEffectiveAccess(
    await request(config, "GET", PATHS.ownAccess, signal ? { signal } : {}),
  );
}

/** Why the signed-in Account can or cannot use one permission, anywhere or at one of its own scopes.
 * Not recorded. */
export async function explainOwnAccess(
  config: EkklesiaHostConfig,
  permission: string,
  scope: string | undefined,
  signal?: AbortSignal,
): Promise<HostPermissionAccess> {
  const query = new URLSearchParams({ permission: permissionId(permission) });
  if (scope !== undefined) {
    query.set("scope", scope);
  }
  const payload = await request(
    config,
    "GET",
    `${PATHS.ownExplain}?${query.toString()}`,
    signal ? { signal } : {},
  );
  return parsePermissionAccess(record(payload).explanation);
}

function inspectionPath(userId: string, suffix: string): string {
  const path = accountApiPath(userId, `/access${suffix}`);
  if (path === undefined) {
    throw new HostAccessError({ code: "ACCESS_INSPECTION_ACCOUNT_NOT_FOUND", status: 404 });
  }
  return path;
}

/** Another Account's effective access, for an inspector. **Recorded before it is answered**
 * (ADR 0092 §6): only ever called from a deliberate action. */
export async function inspectAccess(
  config: EkklesiaHostConfig,
  userId: string,
  signal?: AbortSignal,
): Promise<HostEffectiveAccess> {
  return parseEffectiveAccess(
    await request(config, "GET", inspectionPath(userId, ""), signal ? { signal } : {}),
  );
}

/** Why another Account can or cannot use one permission, unscoped (ADR 0092 §5). Recorded. */
export async function explainInspectedAccess(
  config: EkklesiaHostConfig,
  userId: string,
  permission: string,
  signal?: AbortSignal,
): Promise<HostPermissionAccess> {
  const query = new URLSearchParams({ permission: permissionId(permission) });
  const payload = await request(
    config,
    "GET",
    `${inspectionPath(userId, "/explain")}?${query.toString()}`,
    signal ? { signal } : {},
  );
  return parsePermissionAccess(record(payload).explanation);
}

// ----- Finding an Account, and names (ADR 0097 §3, §4) --------------------------------------------

export interface HostAccountMatch {
  readonly id: string;
  readonly status: "active" | "deactivated";
  readonly displayName?: string;
}

/** One Account by its exact sign-in email (ADR 0097 §3). The address goes only in the body.
 * Recorded and limited by the server; called only when Find is pressed. */
export async function lookupAccount(
  config: EkklesiaHostConfig,
  email: string,
  signal?: AbortSignal,
): Promise<HostAccountMatch | null> {
  const payload = record(
    await request(config, "POST", PATHS.lookup, { body: { email }, ...(signal ? { signal } : {}) }),
  );
  if (payload.match === null) {
    return null;
  }
  const match = record(payload.match);
  if (!isAccountId(match.id) || (match.status !== "active" && match.status !== "deactivated")) {
    throw invalid();
  }
  const displayName = optionalText(match.displayName);
  return Object.freeze({
    id: match.id,
    status: match.status,
    ...(displayName === undefined ? {} : { displayName }),
  });
}

// ----- The Accounts directory, and one Account (ADR 0097 §2, design §3.2, §3.3) -------------------

/** The directory's status filter as the request carries it. "All" is the field's absence. */
export type AccountStatusFilter = "active" | "deactivated";

/** A directory search: 2 to 100 characters once trimmed, as the API accepts (design §7.3). */
export const ACCOUNT_SEARCH_MIN_LENGTH = 2;
export const ACCOUNT_SEARCH_MAX_LENGTH = 100;

/** Rows per directory page (design §3.2: "Show more" adds the next 50). */
export const ACCOUNT_DIRECTORY_PAGE_SIZE = 50;

/** One Account in the directory: ADR 0074's Account data and nothing else. Never a Person, a
 * membership, a group, or anything about its access. */
export interface HostDirectoryAccount {
  readonly id: string;
  /** As stored: may be blank, so a page names it by its email then. */
  readonly displayName: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly status: "active" | "deactivated";
  readonly platformOwner: boolean;
  readonly createdAt: Date;
}

/** One Account's details. `onlyActivePlatformOwner` says the host command would refuse to
 * deactivate it now (ADR 0088 §7); the page never works that out itself. */
export interface HostAccountDetails extends HostDirectoryAccount {
  readonly onlyActivePlatformOwner: boolean;
}

/** The trimmed search text the API accepts, or `undefined` when it is too short or too long: a
 * page checks this before asking, so a search the API would refuse is never sent (and counted). */
export function accountSearchText(typed: string): string | undefined {
  const trimmed = typed.trim();
  return trimmed.length >= ACCOUNT_SEARCH_MIN_LENGTH && trimmed.length <= ACCOUNT_SEARCH_MAX_LENGTH
    ? trimmed
    : undefined;
}

function directoryAccountFields(row: Record<string, unknown>): HostDirectoryAccount {
  if (!isAccountId(row.id) || (row.status !== "active" && row.status !== "deactivated")) {
    throw invalid();
  }
  return {
    createdAt: instant(row.createdAt),
    displayName: text(row.displayName),
    email: text(row.email),
    emailVerified: bool(row.emailVerified),
    id: row.id,
    platformOwner: bool(row.platformOwner),
    status: row.status,
  };
}

function parseDirectoryAccount(value: unknown): HostDirectoryAccount {
  return Object.freeze(directoryAccountFields(record(value)));
}

/**
 * One page of the Accounts directory (design §3.2). **Recorded and limited by the server** before it
 * answers (design §7.3), so a page asks only on opening, a Search, a filter change, Show more, or a
 * deliberate Try again, never by itself. The search text travels only in the body.
 *
 * The cursor is the server's, passed back untouched: never read, built, or changed. A cursor the
 * server no longer accepts is answered `400 INVALID_REQUEST`, and the page explains it.
 */
export async function listAccountDirectory(
  config: EkklesiaHostConfig,
  options: {
    readonly query?: string;
    readonly status?: AccountStatusFilter;
    readonly cursor?: string;
    readonly signal?: AbortSignal;
  } = {},
): Promise<HostPage<HostDirectoryAccount>> {
  // Absent fields only: the API reads an explicit `null` as a malformed request (#264).
  const body = {
    limit: ACCOUNT_DIRECTORY_PAGE_SIZE,
    ...(options.query === undefined ? {} : { query: options.query }),
    ...(options.status === undefined ? {} : { status: options.status }),
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
  };
  const payload = record(
    await request(config, "POST", PATHS.directory, {
      body,
      ...(options.signal ? { signal: options.signal } : {}),
    }),
  );
  const items = list(payload.accounts, parseDirectoryAccount);
  const nextCursor = nullableText(payload.nextCursor);
  if (nextCursor === "") {
    throw invalid();
  }
  return Object.freeze({ items, nextCursor });
}

/**
 * One Account's details (design §3.3), by its opaque id. Recorded and limited as a directory read;
 * an Account that does not exist is `404 ACCOUNT_NOT_FOUND`, recorded too. An answer about any other
 * Account than the one asked for is refused as unreadable, so a page never shows one.
 */
export async function loadAccountDetails(
  config: EkklesiaHostConfig,
  accountId: string,
  signal?: AbortSignal,
): Promise<HostAccountDetails> {
  const path = accountApiPath(accountId);
  if (path === undefined) {
    throw new HostAccessError({ code: "ACCOUNT_NOT_FOUND", status: 404 });
  }
  const payload = record(await request(config, "GET", path, signal ? { signal } : {}));
  const account = record(payload.account);
  const fields = directoryAccountFields(account);
  if (fields.id !== accountId) {
    throw invalid();
  }
  return Object.freeze({
    ...fields,
    onlyActivePlatformOwner: bool(account.onlyActivePlatformOwner),
  });
}

/** Display names, for a viewer who holds `core.accounts.display-names.read` (ADR 0097 §4). An
 * unknown Account is `null`. */
export async function loadDisplayNames(
  config: EkklesiaHostConfig,
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, string | null>> {
  const payload = record(
    await request(config, "POST", PATHS.displayNames, {
      body: { ids: [...ids] },
      ...(signal ? { signal } : {}),
    }),
  );
  const names = record(payload.names);
  const result = new Map<string, string | null>();
  for (const id of ids) {
    const name = names[id];
    if (name !== undefined) {
      result.set(id, nullableText(name));
    }
  }
  return result;
}

// ----- The permission catalog and scope choices (ADR 0097 §7, §8) ---------------------------------

export interface HostCatalogPermission {
  readonly id: string;
  readonly description: string;
  readonly baseline: string;
  /** The approved declaration's scope types, as recorded. Never used for a choice (design §7.5). */
  readonly approvedScopeTypes: readonly string[];
  readonly implies: readonly string[];
  /** What Core accepts now: the only scope types a page offers (ADR 0097 §7). */
  readonly acceptedScopeTypes: readonly string[];
  readonly module: { readonly id: string; readonly name: string | null } | null;
  readonly state: string;
  readonly registered: boolean;
  readonly awaitingReview: boolean;
  readonly administrative: boolean;
}

function parseCatalogPermission(value: unknown): HostCatalogPermission {
  const entry = record(value);
  const approved = record(entry.approved);
  const module = entry.module === null ? null : record(entry.module);
  return Object.freeze({
    acceptedScopeTypes: list(entry.acceptedScopeTypes, scopeTypeId),
    administrative: bool(entry.administrative),
    approvedScopeTypes: list(approved.scopeTypes, scopeTypeId),
    awaitingReview: bool(entry.awaitingReview),
    baseline: text(approved.baseline),
    description: text(approved.description),
    id: permissionId(entry.id),
    implies: list(approved.implies, permissionId),
    module:
      module === null
        ? null
        : Object.freeze({ id: text(module.id), name: nullableText(module.name) }),
    registered: bool(entry.registered),
    state: text(entry.state),
  });
}

export async function loadPermissionCatalog(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<readonly HostCatalogPermission[]> {
  const payload = await request(config, "GET", PATHS.catalog, signal ? { signal } : {});
  return list(record(payload).permissions, parseCatalogPermission);
}

export interface HostScopeChoices {
  /** True exactly when the viewer's reach with this management permission is unscoped. */
  readonly everywhere: boolean;
  readonly scopes: readonly { readonly scope: string; readonly label: string }[];
}

/** The scopes this viewer may choose for one operation (ADR 0097 §8). `type` omitted asks only
 * whether the viewer's reach is everywhere. */
export async function loadScopeChoices(
  config: EkklesiaHostConfig,
  management: ManagementPermission,
  type: string | undefined,
  signal?: AbortSignal,
): Promise<HostScopeChoices> {
  const query = new URLSearchParams({ management });
  if (type !== undefined) {
    query.set("type", scopeTypeId(type));
  }
  const payload = record(
    await request(
      config,
      "GET",
      `${PATHS.scopeChoices}?${query.toString()}`,
      signal ? { signal } : {},
    ),
  );
  return Object.freeze({
    everywhere: bool(payload.everywhere),
    scopes: list(payload.scopes, (value) => {
      const choice = record(value);
      return Object.freeze({ label: text(choice.label), scope: text(choice.scope) });
    }),
  });
}

// ----- Permission review (ADR 0093, ADR 0097 design §3.14; task 19d) --------------------------------

/** A permission's baseline: who holds it with no role or grant. */
export type HostPermissionBaseline = "restricted" | "authenticated" | "public";

/** One declaration of a permission: approved, waiting, or installed now. */
export interface HostReviewDeclaration {
  readonly baseline: HostPermissionBaseline;
  readonly scopeTypes: readonly string[];
  readonly implies: readonly string[];
  readonly description: string;
  readonly moduleVersion: string | null;
  readonly relationshipGrantable: boolean;
}

/** How the declaration that waits, or that is installed now, differs from the approved one. */
export interface HostReviewChanges {
  readonly baseline: "same" | "looser" | "stricter";
  readonly relationshipGrantable: "same" | "added" | "removed";
  readonly scopeTypesAdded: readonly string[];
  readonly scopeTypesRemoved: readonly string[];
  readonly impliesAdded: readonly string[];
  readonly impliesRemoved: readonly string[];
  readonly descriptionChanged: boolean;
}

export interface HostReviewHolderCounts {
  readonly accounts: number;
  readonly assignments: number;
  readonly grants: number;
  readonly relationshipGrants: number;
}

/** Who a decision would affect: counts only, never an Account or a scope (ADR 0093 §1). */
export interface HostReviewImpact {
  readonly baseline: HostPermissionBaseline;
  readonly accounts: number;
  readonly direct: HostReviewHolderCounts;
  readonly indirect: HostReviewHolderCounts;
  readonly ineffective: {
    readonly archivedRoleAssignments: number;
    readonly deactivatedAccounts: number;
    readonly scopeTypeNotAccepted: number;
    readonly throughSuspended: number;
    readonly relationshipNotApproved: number;
  };
  readonly roles: { readonly direct: number; readonly indirect: number };
  readonly references: {
    readonly assignments: number;
    readonly grants: number;
    readonly relationshipGrants: number;
  };
  readonly untypedScopes: number;
}

export interface HostReviewManagementCounts {
  readonly grants: number;
  readonly assignments: number;
}

/** The access management a decision would restore with a scope type (ADR 0095 §3): counts only. */
export interface HostReviewManagementRestored {
  readonly scopeTypes: number;
  readonly rolesAssign: HostReviewManagementCounts;
  readonly grantsManage: HostReviewManagementCounts;
  readonly accounts: number;
  readonly relationshipOnly: { readonly grants: number; readonly accounts: number };
  readonly ineffective: {
    readonly archivedRoleAssignments: number;
    readonly deactivatedAccounts: number;
  };
}

export const REVIEW_KINDS = Object.freeze(["dormant", "returned", "expansion"] as const);
export type HostReviewKind = (typeof REVIEW_KINDS)[number];

/** The host operator's decisions an item offers, in order (ADR 0093 §2). */
export const REVIEW_HOST_ACTIONS = Object.freeze([
  "reactivate",
  "start-fresh",
  "accept-expansion",
] as const);
export type HostReviewAction = (typeof REVIEW_HOST_ACTIONS)[number];

/** One permission that waits for a decision. */
export interface HostPermissionReview {
  readonly permission: string;
  readonly moduleId: string | null;
  readonly kind: HostReviewKind;
  readonly state: "dormant" | "pending_review" | "active";
  readonly registered: boolean;
  readonly approved: HostReviewDeclaration;
  readonly pending: HostReviewDeclaration | null;
  readonly current: HostReviewDeclaration | null;
  readonly changes: HostReviewChanges | null;
  readonly affects: HostReviewImpact;
  readonly managementRestored: HostReviewManagementRestored;
  readonly impliedBy: readonly string[];
  readonly scopeTypesWithoutOwner: readonly string[];
  readonly hostActions: readonly HostReviewAction[];
}

/** A count: a non-negative whole number. */
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalid();
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) {
    throw invalid();
  }
  return found;
}

const BASELINES = Object.freeze(["restricted", "authenticated", "public"] as const);
const REVIEW_STATES = Object.freeze(["dormant", "pending_review", "active"] as const);

function parseDeclaration(value: unknown): HostReviewDeclaration {
  const declaration = record(value);
  return Object.freeze({
    baseline: oneOf(declaration.baseline, BASELINES),
    description: text(declaration.description),
    implies: list(declaration.implies, permissionId),
    moduleVersion: nullableText(declaration.moduleVersion),
    relationshipGrantable: bool(declaration.relationshipGrantable),
    scopeTypes: list(declaration.scopeTypes, scopeTypeId),
  });
}

function parseChanges(value: unknown): HostReviewChanges {
  const changes = record(value);
  return Object.freeze({
    baseline: oneOf(changes.baseline, ["same", "looser", "stricter"] as const),
    descriptionChanged: bool(changes.descriptionChanged),
    impliesAdded: list(changes.impliesAdded, permissionId),
    impliesRemoved: list(changes.impliesRemoved, permissionId),
    relationshipGrantable: oneOf(changes.relationshipGrantable, [
      "same",
      "added",
      "removed",
    ] as const),
    scopeTypesAdded: list(changes.scopeTypesAdded, scopeTypeId),
    scopeTypesRemoved: list(changes.scopeTypesRemoved, scopeTypeId),
  });
}

function parseHolderCounts(value: unknown): HostReviewHolderCounts {
  const counts = record(value);
  return Object.freeze({
    accounts: count(counts.accounts),
    assignments: count(counts.assignments),
    grants: count(counts.grants),
    relationshipGrants: count(counts.relationshipGrants),
  });
}

function parseImpact(value: unknown): HostReviewImpact {
  const impact = record(value);
  const ineffective = record(impact.ineffective);
  const roles = record(impact.roles);
  const references = record(impact.references);
  return Object.freeze({
    accounts: count(impact.accounts),
    baseline: oneOf(impact.baseline, BASELINES),
    direct: parseHolderCounts(impact.direct),
    indirect: parseHolderCounts(impact.indirect),
    ineffective: Object.freeze({
      archivedRoleAssignments: count(ineffective.archivedRoleAssignments),
      deactivatedAccounts: count(ineffective.deactivatedAccounts),
      relationshipNotApproved: count(ineffective.relationshipNotApproved),
      scopeTypeNotAccepted: count(ineffective.scopeTypeNotAccepted),
      throughSuspended: count(ineffective.throughSuspended),
    }),
    references: Object.freeze({
      assignments: count(references.assignments),
      grants: count(references.grants),
      relationshipGrants: count(references.relationshipGrants),
    }),
    roles: Object.freeze({ direct: count(roles.direct), indirect: count(roles.indirect) }),
    untypedScopes: count(impact.untypedScopes),
  });
}

function parseManagementCounts(value: unknown): HostReviewManagementCounts {
  const counts = record(value);
  return Object.freeze({ assignments: count(counts.assignments), grants: count(counts.grants) });
}

function parseManagementRestored(value: unknown): HostReviewManagementRestored {
  const restored = record(value);
  const relationshipOnly = record(restored.relationshipOnly);
  const ineffective = record(restored.ineffective);
  return Object.freeze({
    accounts: count(restored.accounts),
    grantsManage: parseManagementCounts(restored.grantsManage),
    ineffective: Object.freeze({
      archivedRoleAssignments: count(ineffective.archivedRoleAssignments),
      deactivatedAccounts: count(ineffective.deactivatedAccounts),
    }),
    relationshipOnly: Object.freeze({
      accounts: count(relationshipOnly.accounts),
      grants: count(relationshipOnly.grants),
    }),
    rolesAssign: parseManagementCounts(restored.rolesAssign),
    scopeTypes: count(restored.scopeTypes),
  });
}

/** A review item's module: `null` for Platform, otherwise a module id by the contract's grammar. */
function reviewModuleId(value: unknown): string | null {
  if (value === null) {
    return null;
  }
  if (!isModuleId(value)) {
    throw invalid();
  }
  return value;
}

/**
 * One review item, field by field. Only the fields the item carries are kept, so anything else an
 * answer might hold (an Account id, a scope) never reaches a page. A host action the item lists is
 * kept only when it is one of the three, so nothing else can ever be offered as a command. An id
 * that isn't the contract's (a permission, a module, an implied permission, a scope type) refuses
 * the whole answer: a page shows nothing of it, rather than part of it.
 */
function parseReviewItem(value: unknown): HostPermissionReview {
  const item = record(value);
  return Object.freeze({
    affects: parseImpact(item.affects),
    approved: parseDeclaration(item.approved),
    changes: item.changes === null ? null : parseChanges(item.changes),
    current: item.current === null ? null : parseDeclaration(item.current),
    hostActions: list(item.hostActions, (action) => oneOf(action, REVIEW_HOST_ACTIONS)),
    impliedBy: list(item.impliedBy, permissionId),
    kind: oneOf(item.kind, REVIEW_KINDS),
    managementRestored: parseManagementRestored(item.managementRestored),
    moduleId: reviewModuleId(item.moduleId),
    pending: item.pending === null ? null : parseDeclaration(item.pending),
    permission: permissionId(item.permission),
    registered: bool(item.registered),
    scopeTypesWithoutOwner: list(item.scopeTypesWithoutOwner, scopeTypeId),
    state: oneOf(item.state, REVIEW_STATES),
  });
}

function reviewPath(permission: string, suffix = ""): string {
  return `${PATHS.reviews}/${encodeURIComponent(permissionId(permission))}${suffix}`;
}

/** Every permission that waits for a decision (`roles.manage`). Unrecorded. */
export async function listPermissionReviews(
  config: EkklesiaHostConfig,
  signal?: AbortSignal,
): Promise<readonly HostPermissionReview[]> {
  const payload = await request(config, "GET", PATHS.reviews, signal ? { signal } : {});
  return list(record(payload).items, parseReviewItem);
}

/** One permission that waits, or `404 PERMISSION_REVIEW_NOT_FOUND` when none waits under that id. */
export async function loadPermissionReview(
  config: EkklesiaHostConfig,
  permission: string,
  signal?: AbortSignal,
): Promise<HostPermissionReview> {
  const path = reviewPath(permission);
  const payload = await request(config, "GET", path, signal ? { signal } : {});
  const item = parseReviewItem(record(payload).item);
  if (item.permission !== permission) {
    throw invalid();
  }
  return item;
}

/**
 * Keeps a suspended permission switched off (ADR 0093 §3): records the decision and changes nobody's
 * access. Its body is empty. It answers the item as it stands after the decision; it is never sent
 * again by itself.
 */
export async function keepPermissionDormant(
  config: EkklesiaHostConfig,
  permission: string,
  signal?: AbortSignal,
): Promise<HostPermissionReview> {
  const path = reviewPath(permission, "/keep-dormant");
  const payload = await request(config, "POST", path, {
    body: {},
    ...(signal ? { signal } : {}),
  });
  const item = parseReviewItem(record(payload).item);
  if (item.permission !== permission) {
    throw invalid();
  }
  return item;
}
