import { decodeEkklesiaUserId, isPlainEkklesiaUserId } from "@ekklesia/module-ui-sdk";
import type { DashboardSettingsAccess } from "../../src/host-protocol.js";

/**
 * A fake of the API the access pages read and change (task 19b), at the `fetch` level: the pages run
 * their real access client against it, so every request they make is recorded exactly as sent
 * (method, URL, body), and every answer is the wire shape the client validates. The shapes are the
 * ones `apps/api`'s live parity test proves the real routes return.
 *
 * Everything is in memory and per test. A test can answer any request itself first (`respond`), or
 * hold one open (`hold`) to prove stale and out-of-order answers are dropped.
 */

export interface AccessCall {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly search: URLSearchParams;
  readonly body: unknown;
}

export interface WireRole {
  id: string;
  name: string;
  description: string;
  scopeType: string | null;
  permissions: string[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WireRow {
  id: string;
  scope: string | null;
  scopeLabel?: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface WireAssignment extends WireRow {
  roleId: string;
  userId: string;
}

export interface WireGrant extends WireRow {
  permission: string;
  userId: string;
  sourceKind: "explicit";
}

export interface WireCatalogEntry {
  id: string;
  approved: {
    description: string;
    baseline: string;
    scopeTypes: string[];
    implies: string[];
  };
  acceptedScopeTypes: string[];
  module: { id: string; name: string | null } | null;
  state: string;
  registered: boolean;
  awaitingReview: boolean;
  administrative: boolean;
}

export type WireScope =
  | null
  | { id: string; label?: string }
  | { label: string }
  | { hidden: true };

export interface WireSource {
  kind: string;
  scope: WireScope;
  expiresAt: string | null;
  roleId?: string;
  roleName?: string;
  includedBy?: string;
}

export interface WireNearMiss extends WireSource {
  why: string;
}

export interface WirePermissionAccess {
  permission: string;
  description: string | null;
  registered: boolean;
  allowed: boolean;
  outcome: string;
  baseline: string | null;
  sources: WireSource[];
  nearMisses: WireNearMiss[];
}

export interface WireAccess {
  userId: string;
  deactivated: boolean;
  permissions: WirePermissionAccess[];
}

/** One Account as the directory answers it (19a's `AccountDirectoryEntry`). */
export interface WireDirectoryAccount {
  id: string;
  displayName: string;
  email: string;
  emailVerified: boolean;
  status: "active" | "deactivated";
  platformOwner: boolean;
  createdAt: string;
}

/** A test's own answer to a request, or `undefined` for the fake's own. It may answer later, and
 * still leave the answer to the fake by resolving to `undefined`. */
export type Responder = (call: AccessCall) => Response | Promise<Response | undefined> | undefined;

/** One declaration of a permission in a review item, on the wire (task 19d). */
export interface WireReviewDeclaration {
  baseline: "restricted" | "authenticated" | "public";
  scopeTypes: string[];
  implies: string[];
  description: string;
  moduleVersion: string | null;
  relationshipGrantable: boolean;
}

/** A review item exactly as `GET /api/v1/permission-reviews` answers it (ADR 0093). */
export interface WireReviewItem {
  permission: string;
  moduleId: string | null;
  kind: "dormant" | "returned" | "expansion";
  state: "dormant" | "pending_review" | "active";
  registered: boolean;
  approved: WireReviewDeclaration;
  pending: WireReviewDeclaration | null;
  current: WireReviewDeclaration | null;
  changes: {
    baseline: "same" | "looser" | "stricter";
    relationshipGrantable: "same" | "added" | "removed";
    scopeTypesAdded: string[];
    scopeTypesRemoved: string[];
    impliesAdded: string[];
    impliesRemoved: string[];
    descriptionChanged: boolean;
  } | null;
  affects: {
    baseline: "restricted" | "authenticated" | "public";
    accounts: number;
    direct: { accounts: number; assignments: number; grants: number; relationshipGrants: number };
    indirect: { accounts: number; assignments: number; grants: number; relationshipGrants: number };
    ineffective: {
      archivedRoleAssignments: number;
      deactivatedAccounts: number;
      scopeTypeNotAccepted: number;
      throughSuspended: number;
      relationshipNotApproved: number;
    };
    roles: { direct: number; indirect: number };
    references: { assignments: number; grants: number; relationshipGrants: number };
    untypedScopes: number;
  };
  managementRestored: {
    scopeTypes: number;
    rolesAssign: { grants: number; assignments: number };
    grantsManage: { grants: number; assignments: number };
    accounts: number;
    relationshipOnly: { grants: number; accounts: number };
    ineffective: { archivedRoleAssignments: number; deactivatedAccounts: number };
  };
  impliedBy: string[];
  scopeTypesWithoutOwner: string[];
  hostActions: ("reactivate" | "start-fresh" | "accept-expansion")[];
}

export function reviewDeclaration(
  partial: Partial<WireReviewDeclaration> = {},
): WireReviewDeclaration {
  return {
    baseline: "restricted",
    description: "Edit boards",
    implies: [],
    moduleVersion: "1.2.0",
    relationshipGrantable: false,
    scopeTypes: [],
    ...partial,
  };
}

const NO_CHANGES = {
  baseline: "same" as const,
  descriptionChanged: false,
  impliesAdded: [],
  impliesRemoved: [],
  relationshipGrantable: "same" as const,
  scopeTypesAdded: [],
  scopeTypesRemoved: [],
};

/** A review item with every count zero and nothing waiting, for a test to fill in. */
export function reviewItem(
  permission: string,
  partial: Partial<Omit<WireReviewItem, "permission">> = {},
): WireReviewItem {
  const kind = partial.kind ?? "returned";
  const holders = { accounts: 0, assignments: 0, grants: 0, relationshipGrants: 0 };
  const approved = partial.approved ?? reviewDeclaration();
  return {
    affects: {
      accounts: 0,
      baseline: "restricted",
      direct: { ...holders },
      indirect: { ...holders },
      ineffective: {
        archivedRoleAssignments: 0,
        deactivatedAccounts: 0,
        relationshipNotApproved: 0,
        scopeTypeNotAccepted: 0,
        throughSuspended: 0,
      },
      references: { assignments: 0, grants: 0, relationshipGrants: 0 },
      roles: { direct: 0, indirect: 0 },
      untypedScopes: 0,
    },
    approved,
    changes: kind === "dormant" ? null : { ...NO_CHANGES },
    current: kind === "dormant" ? null : approved,
    hostActions: kind === "dormant" ? [] : kind === "returned" ? ["reactivate"] : [],
    impliedBy: [],
    kind,
    managementRestored: {
      accounts: 0,
      grantsManage: { assignments: 0, grants: 0 },
      ineffective: { archivedRoleAssignments: 0, deactivatedAccounts: 0 },
      relationshipOnly: { accounts: 0, grants: 0 },
      rolesAssign: { assignments: 0, grants: 0 },
      scopeTypes: 0,
    },
    moduleId: permission.startsWith("core.") ? null : (permission.split(".")[0] ?? null),
    pending: null,
    permission,
    registered: kind !== "dormant",
    scopeTypesWithoutOwner: [],
    state: kind === "dormant" ? "dormant" : kind === "returned" ? "pending_review" : "active",
    ...partial,
  };
}

export interface AccessServerOptions {
  readonly viewerId?: string;
  /** Who may sign in, by email, as which Account id: sign-out and sign-in change the viewer, so a
   * test can prove nothing of one viewer's reaches the next. */
  readonly signIns?: Record<string, string>;
  readonly access?: Partial<DashboardSettingsAccess>;
  /** The Settings sections listed; `access` is added whenever any of its flags is set. */
  readonly sections?: readonly string[];
  readonly roles?: WireRole[];
  readonly assignments?: Record<string, WireAssignment[]>;
  readonly grants?: Record<string, WireGrant[]>;
  readonly catalog?: WireCatalogEntry[] | "denied" | "fails";
  readonly ownAccess?: WireAccess;
  readonly inspected?: Record<string, WireAccess>;
  /** Names the viewer may read; `"denied"` refuses the route as a viewer without the permission. */
  readonly names?: Record<string, string | null> | "denied";
  readonly lookup?: Record<
    string,
    { id: string; status: "active" | "deactivated"; displayName?: string }
  >;
  /**
   * The Accounts directory, in its order (task 19c), when the Settings response lists `accounts`
   * (`sections`). Its routes answer as 19a's do: the same body checks, opaque cursors, and
   * `onlyActivePlatformOwner` on a detail. `"denied"` refuses them as the gate does.
   */
  readonly directory?: WireDirectoryAccount[] | "denied";
  /**
   * What waits for review (task 19d), answered only when the Settings response gives
   * `access.review`; otherwise the routes refuse as their `roles.manage` gate does. `"fails"`
   * answers `503 PERMISSION_REVIEW_FAILED`.
   */
  readonly reviews?: WireReviewItem[] | "fails";
  readonly scopeChoices?: (
    management: string,
    type: string | null,
  ) => { everywhere: boolean; scopes: { scope: string; label: string }[] } | Response;
  readonly respond?: Responder;
  /** Answers even a cancelled request, as a fetch whose answer was already on its way may: proves
   * a page drops a late answer by itself, not only because its request was aborted. */
  readonly ignoreAborts?: boolean;
}

export interface AccessServer {
  fetch: typeof fetch;
  readonly calls: AccessCall[];
  readonly state: {
    reviews: WireReviewItem[];
    roles: WireRole[];
    assignments: Record<string, WireAssignment[]>;
    grants: Record<string, WireGrant[]>;
  };
  /** Requests that change something: every method but GET, except the two reads sent as POST. */
  readonly mutations: () => AccessCall[];
  /** Requests to one path (ignoring the query), optionally of one method. */
  readonly to: (path: string | RegExp, method?: string) => AccessCall[];
  /** Holds the next request to a path open until `release` is called; returns the release. */
  readonly hold: (path: string | RegExp, method?: string) => { release: () => void };
  /** Replaces the responder (for a later step of a test). */
  respond: Responder | undefined;
}

export const NOW = "2026-11-20T12:00:00.000Z";
export const VIEWER = "u_viewer";

let counter = 0;
/** A canonical UUID, distinct per call. */
export function uuid(seed?: number): string {
  counter += 1;
  const n = (seed ?? counter).toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${n}`;
}

export function role(input: Partial<WireRole> & { name: string }): WireRole {
  return {
    archivedAt: null,
    createdAt: NOW,
    description: "",
    id: uuid(),
    permissions: [],
    scopeType: null,
    updatedAt: NOW,
    ...input,
  };
}

export function catalogEntry(
  id: string,
  input: {
    description?: string;
    accepted?: string[];
    approvedScopeTypes?: string[];
    module?: { id: string; name: string | null } | null;
    state?: string;
    registered?: boolean;
    awaitingReview?: boolean;
    administrative?: boolean;
    implies?: string[];
  } = {},
): WireCatalogEntry {
  const moduleId = id.split(".")[0] ?? "core";
  return {
    acceptedScopeTypes: input.accepted ?? [],
    administrative: input.administrative ?? id.startsWith("core.authorization."),
    approved: {
      baseline: "restricted",
      description: input.description ?? id,
      implies: input.implies ?? [],
      scopeTypes: input.approvedScopeTypes ?? input.accepted ?? [],
    },
    awaitingReview: input.awaitingReview ?? false,
    id,
    module:
      input.module === undefined
        ? moduleId === "core"
          ? null
          : { id: moduleId, name: moduleId[0]?.toUpperCase() + moduleId.slice(1) }
        : input.module,
    registered: input.registered ?? true,
    state: input.state ?? "active",
  };
}

export function assignment(
  userId: string,
  roleId: string,
  input: Partial<WireAssignment> = {},
): WireAssignment {
  return {
    createdAt: NOW,
    expiresAt: null,
    id: uuid(),
    revokedAt: null,
    roleId,
    scope: null,
    userId,
    ...input,
  };
}

export function grant(
  userId: string,
  permission: string,
  input: Partial<WireGrant> = {},
): WireGrant {
  return {
    createdAt: NOW,
    expiresAt: null,
    id: uuid(),
    permission,
    revokedAt: null,
    scope: null,
    sourceKind: "explicit",
    userId,
    ...input,
  };
}

export function permissionAccess(
  permission: string,
  input: Partial<WirePermissionAccess> = {},
): WirePermissionAccess {
  return {
    allowed: input.outcome === undefined || input.outcome === "allowed",
    baseline: null,
    description: permission,
    nearMisses: [],
    outcome: "allowed",
    permission,
    registered: true,
    sources: [],
    ...input,
  };
}

export const CORE_CATALOG: WireCatalogEntry[] = [
  catalogEntry("core.authorization.roles.manage", { description: "Edit roles" }),
  catalogEntry("core.authorization.roles.assign", { description: "Assign roles" }),
  catalogEntry("core.authorization.grants.manage", { description: "Give access directly" }),
  catalogEntry("core.authorization.access.inspect", { description: "See what an Account can do" }),
  catalogEntry("core.devices.manage", { administrative: false, description: "Manage displays" }),
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });
const denied = (permission?: string) =>
  json({ code: "AUTHORIZATION_DENIED", ...(permission === undefined ? {} : { permission }) }, 403);

/** A directory cursor, opaque to the page: the offset of the next row, in this fake's own spelling. */
export function directoryCursor(offset: number): string {
  return `next.${offset}.c2lnbmVk`;
}

/** The directory's `POST`, checked as 19a checks it (an explicit `null` is not omission). */
function directoryPage(accounts: WireDirectoryAccount[], body: Record<string, unknown>): Response {
  const invalid = () => json({ code: "INVALID_REQUEST" }, 400);
  if (Object.keys(body).some((key) => !["cursor", "limit", "query", "status"].includes(key))) {
    return invalid();
  }
  let query: string | undefined;
  if (Object.hasOwn(body, "query")) {
    if (typeof body.query !== "string") return invalid();
    query = body.query.trim();
    if (query.length < 2 || query.length > 100) return invalid();
  }
  const status = Object.hasOwn(body, "status") ? body.status : "all";
  if (status !== "all" && status !== "active" && status !== "deactivated") return invalid();
  const limit = Object.hasOwn(body, "limit") ? body.limit : 50;
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    return invalid();
  }
  let offset = 0;
  if (Object.hasOwn(body, "cursor")) {
    const match =
      typeof body.cursor === "string" ? /^next\.(\d+)\.c2lnbmVk$/u.exec(body.cursor) : null;
    if (match === null) return invalid();
    offset = Number(match[1]);
  }
  const needle = query?.toLowerCase();
  const matching = accounts.filter(
    (entry) =>
      (status === "all" || entry.status === status) &&
      (needle === undefined ||
        entry.displayName.toLowerCase().includes(needle) ||
        entry.email.toLowerCase().includes(needle)),
  );
  const page = matching.slice(offset, offset + limit);
  const next = offset + limit < matching.length ? directoryCursor(offset + limit) : null;
  return json({ accounts: page, nextCursor: next });
}

/** One directory row, with defaults. */
export function directoryAccount(
  input: Partial<WireDirectoryAccount> & { id: string },
): WireDirectoryAccount {
  return {
    createdAt: "2026-03-12T09:30:00.000Z",
    displayName: `Account ${input.id}`,
    email: `${input.id}@example.org`,
    emailVerified: true,
    platformOwner: false,
    status: "active",
    ...input,
  };
}

function settingsAccess(partial: Partial<DashboardSettingsAccess>): DashboardSettingsAccess {
  return {
    assignRoles: false,
    editRoles: false,
    findAccount: false,
    inspect: false,
    manageGrants: false,
    review: false,
    roles: false,
    ...partial,
  };
}

export function createAccessServer(options: AccessServerOptions = {}): AccessServer {
  let viewerId: string | undefined = options.viewerId ?? VIEWER;
  const access = settingsAccess(options.access ?? {});
  // As the real response lists it: whenever any of its flags holds (`dashboard-settings-routes.ts`).
  const opensAccess = Object.values(access).some(Boolean);
  const sections = [
    ...(options.sections ?? ["branding"]),
    ...(opensAccess && !(options.sections ?? []).includes("access") ? ["access"] : []),
  ];
  const state = {
    assignments: structuredClone(options.assignments ?? {}),
    grants: structuredClone(options.grants ?? {}),
    reviews: structuredClone(Array.isArray(options.reviews) ? options.reviews : []),
    roles: structuredClone(options.roles ?? []),
  };
  const calls: AccessCall[] = [];
  const holds: { path: string | RegExp; method?: string; gate: Promise<void> }[] = [];
  const server: AccessServer = {
    calls,
    fetch: undefined as unknown as typeof fetch,
    hold: (path, method) => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      holds.push({ gate, path, ...(method === undefined ? {} : { method }) });
      return { release };
    },
    mutations: () =>
      calls.filter(
        (call) =>
          call.method !== "GET" &&
          // Three reads are POSTs, so an address, a search, or a list of ids is never in a URL.
          call.path !== "/api/v1/accounts/lookup" &&
          call.path !== "/api/v1/accounts/directory" &&
          call.path !== "/api/v1/accounts/display-names",
      ),
    respond: options.respond,
    state,
    to: (path, method) =>
      calls.filter(
        (call) =>
          (typeof path === "string" ? call.path === path : path.test(call.path)) &&
          (method === undefined || call.method === method),
      ),
  };
  const matches = (pattern: string | RegExp, path: string) =>
    typeof pattern === "string" ? pattern === path : pattern.test(path);

  const answer = (call: AccessCall): Response => {
    const { method, path, search } = call;
    const body = (call.body ?? {}) as Record<string, unknown>;
    if (path === "/api/auth/sign-out" && method === "POST") {
      viewerId = undefined;
      return json({ success: true });
    }
    if (path === "/api/auth/sign-in/email" && method === "POST") {
      const next = options.signIns?.[String(body.email ?? "")];
      if (next === undefined) return json({ code: "INVALID_EMAIL_OR_PASSWORD" }, 401);
      viewerId = next;
      return json({ ok: true });
    }
    if (path === "/api/v1/principal") {
      return json(
        viewerId === undefined
          ? { kind: "anonymous" }
          : { kind: "authenticated", userId: viewerId },
      );
    }
    if (viewerId === undefined) return denied();
    if (path === "/api/v1/dashboard/navigation") return json({ groups: [], ungrouped: [] });
    if (path === "/api/v1/dashboard/settings") return json({ access, modules: [], sections });
    if (path === "/api/v1/account" && method === "GET") {
      return json({
        email: "viewer@example.test",
        name: "Vera Viewer",
        preferences: { appearance: "light", motion: "system" },
      });
    }
    if (path === "/api/v1/account/access" && method === "GET") {
      return options.ownAccess === undefined
        ? json({ access: { deactivated: false, permissions: [], userId: viewerId } })
        : json({ access: options.ownAccess });
    }
    if (path === "/api/v1/account/access/explain" && method === "GET") {
      const permission = search.get("permission") ?? "";
      const entry = options.ownAccess?.permissions.find((item) => item.permission === permission);
      const described = (Array.isArray(options.catalog) ? options.catalog : CORE_CATALOG).find(
        (item) => item.id === permission,
      );
      return json({
        explanation:
          entry ??
          permissionAccess(permission, {
            allowed: false,
            description: described?.approved.description ?? null,
            outcome: "no-source",
          }),
      });
    }
    if (path === "/api/v1/permissions" && method === "GET") {
      if (options.catalog === "denied") return denied();
      if (options.catalog === "fails") return json({ code: "PERMISSION_CATALOG_FAILED" }, 503);
      return json({ permissions: options.catalog ?? CORE_CATALOG });
    }
    if (path === "/api/v1/permission-reviews" || path.startsWith("/api/v1/permission-reviews/")) {
      // The routes' own gate: `roles.manage`, named by its denial (ADR 0097 §10).
      if (!access.review) return denied("core.authorization.roles.manage");
      if (options.reviews === "fails") return json({ code: "PERMISSION_REVIEW_FAILED" }, 503);
      if (path === "/api/v1/permission-reviews" && method === "GET") {
        return json({ items: state.reviews });
      }
      const itemMatch = /^\/api\/v1\/permission-reviews\/([^/]+)(\/keep-dormant)?$/u.exec(path);
      const item = state.reviews.find((entry) => entry.permission === itemMatch?.[1]);
      if (itemMatch === null) return json({ code: "NOT_FOUND" }, 404);
      if (itemMatch[2] === undefined && method === "GET") {
        return item === undefined
          ? json({ code: "PERMISSION_REVIEW_NOT_FOUND" }, 404)
          : json({ item });
      }
      if (itemMatch[2] !== undefined && method === "POST") {
        if (call.body !== undefined && Object.keys(body).length > 0) {
          return json({ code: "INVALID_REQUEST" }, 400);
        }
        if (item === undefined) return json({ code: "PERMISSION_REVIEW_NOT_FOUND" }, 404);
        if (item.state === "active") return json({ code: "PERMISSION_REVIEW_NOT_SUSPENDED" }, 409);
        return json({ item });
      }
      return json({ code: "NOT_FOUND" }, 404);
    }
    if (path === "/api/v1/scope-choices" && method === "GET") {
      const management = search.get("management") ?? "";
      const choices = options.scopeChoices?.(management, search.get("type")) ?? {
        everywhere: true,
        scopes: [],
      };
      return choices instanceof Response ? choices : json(choices);
    }
    if (path === "/api/v1/accounts/lookup" && method === "POST") {
      if (!access.findAccount) return denied();
      const email = String(body.email ?? "").toLowerCase();
      return json({ match: options.lookup?.[email] ?? null });
    }
    if (path === "/api/v1/accounts/display-names" && method === "POST") {
      if (options.names === "denied" || options.names === undefined) {
        return denied("core.accounts.display-names.read");
      }
      const names = options.names;
      const ids = (body.ids as string[] | undefined) ?? [];
      return json({
        names: Object.fromEntries(ids.filter((id) => id in names).map((id) => [id, names[id]])),
      });
    }
    if (path === "/api/v1/accounts/directory" && method === "POST") {
      if (options.directory === undefined || options.directory === "denied") return denied();
      return directoryPage(options.directory, body);
    }
    // An Account reference as the API reads it (ADR 0100 §8): plain as itself, encoded strictly.
    const reference = (form: string | undefined, raw: string | undefined) =>
      form === "encoded-accounts"
        ? decodeEkklesiaUserId(raw)
        : raw !== undefined && isPlainEkklesiaUserId(raw)
          ? raw
          : undefined;
    const detail = /^\/api\/v1\/(accounts|encoded-accounts)\/([^/]+)$/u.exec(path);
    if (detail && method === "GET" && path !== "/api/v1/accounts/directory") {
      if (options.directory === undefined || options.directory === "denied") return denied();
      if (call.url.includes("?")) return json({ code: "INVALID_REQUEST" }, 400);
      const accountId = reference(detail[1], detail[2]);
      if (accountId === undefined) {
        return json(
          {
            code: detail[1] === "accounts" ? "ACCOUNT_REFERENCE_NOT_PLAIN" : "INVALID_REQUEST",
          },
          400,
        );
      }
      const account = options.directory.find((entry) => entry.id === accountId);
      if (account === undefined) return json({ code: "ACCOUNT_NOT_FOUND" }, 404);
      const activeOwners = options.directory.filter(
        (entry) => entry.platformOwner && entry.status === "active",
      );
      return json({
        account: {
          ...account,
          onlyActivePlatformOwner:
            account.platformOwner && account.status === "active" && activeOwners.length === 1,
        },
      });
    }
    const inspected = /^\/api\/v1\/(accounts|encoded-accounts)\/([^/]+)\/access(\/explain)?$/u.exec(
      path,
    );
    if (inspected && method === "GET") {
      if (!access.inspect) return denied("core.authorization.access.inspect");
      const userId = reference(inspected[1], inspected[2]);
      if (userId === undefined) return json({ code: "INVALID_REQUEST" }, 400);
      const found = options.inspected?.[userId] ?? {
        deactivated: false,
        permissions: [],
        userId,
      };
      if (inspected[3] === undefined) return json({ access: found });
      const permission = search.get("permission") ?? "";
      return json({
        explanation:
          found.permissions.find((item) => item.permission === permission) ??
          permissionAccess(permission, { allowed: false, outcome: "no-source" }),
      });
    }
    // Roles.
    if (path === "/api/v1/roles" && method === "GET") {
      if (!access.roles) return denied();
      const all = search.get("includeArchived") === "true";
      return json({ roles: state.roles.filter((item) => all || item.archivedAt === null) });
    }
    if (path === "/api/v1/roles" && method === "POST") {
      if (!access.editRoles) return denied("core.authorization.roles.manage");
      const created = role({
        description: String(body.description ?? ""),
        name: String(body.name ?? ""),
        scopeType: (body.scopeType as string | undefined) ?? null,
      });
      state.roles.push(created);
      return json({ role: created }, 201);
    }
    const roleMatch = /^\/api\/v1\/roles\/([^/]+)(\/.*)?$/u.exec(path);
    if (roleMatch) {
      const target = state.roles.find((item) => item.id === roleMatch[1]);
      const suffix = roleMatch[2] ?? "";
      if (target === undefined) return json({ code: "ROLE_NOT_FOUND" }, 404);
      if (method === "GET" && suffix === "") return json({ role: target });
      if (!access.editRoles) return denied("core.authorization.roles.manage");
      if (method === "PATCH" && suffix === "") {
        target.name = String(body.name);
        target.description = String(body.description);
      } else if (method === "POST" && suffix === "/permissions") {
        target.permissions = [...new Set([...target.permissions, String(body.permission)])];
      } else if (method === "DELETE" && suffix.startsWith("/permissions/")) {
        const removed = decodeURIComponent(suffix.slice("/permissions/".length));
        target.permissions = target.permissions.filter((item) => item !== removed);
      } else if (method === "PUT" && suffix === "/scope-type") {
        target.scopeType = (body.scopeType as string | null) ?? null;
      } else if (method === "POST" && suffix === "/archive") {
        target.archivedAt = NOW;
      } else if (method === "POST" && suffix === "/unarchive") {
        target.archivedAt = null;
      } else {
        return json({ code: "NOT_FOUND" }, 404);
      }
      return json({ role: target });
    }
    // Assignments and grants.
    const listing = (
      kind: "assignments" | "grants",
      rows: Record<string, (WireAssignment | WireGrant)[]>,
    ) => {
      // `userId` (plain) or `encodedUserId`, exactly one (ADR 0100 §8).
      const plainIds = search.getAll("userId");
      const encodedIds = search.getAll("encodedUserId");
      const userId =
        plainIds.length + encodedIds.length !== 1
          ? undefined
          : plainIds.length === 1
            ? reference("accounts", plainIds[0])
            : reference("encoded-accounts", encodedIds[0]);
      if (userId === undefined) return json({ code: "INVALID_REQUEST" }, 400);
      const all = rows[userId] ?? [];
      const cursor = search.get("cursor");
      const start = cursor === null ? 0 : Number(cursor.replace("c", ""));
      const page = all.slice(start, start + 50);
      const next = start + 50 < all.length ? `c${start + 50}` : null;
      return json({ [kind]: page, nextCursor: next });
    };
    if (path === "/api/v1/role-assignments" && method === "GET") {
      if (!access.assignRoles) return denied();
      return listing("assignments", state.assignments);
    }
    if (path === "/api/v1/grants" && method === "GET") {
      if (!access.manageGrants) return denied();
      return listing("grants", state.grants);
    }
    if (path === "/api/v1/role-assignments" && method === "POST") {
      const created = assignment(String(body.userId), String(body.roleId), {
        expiresAt: (body.expiresAt as string | undefined) ?? null,
        scope: (body.scope as string | undefined) ?? null,
      });
      state.assignments[created.userId] = [created, ...(state.assignments[created.userId] ?? [])];
      return json({ assignment: created }, 201);
    }
    if (path === "/api/v1/grants" && method === "POST") {
      const created = grant(String(body.subjectUserId), String(body.permission), {
        expiresAt: (body.expiresAt as string | undefined) ?? null,
        scope: (body.scope as string | undefined) ?? null,
      });
      state.grants[created.userId] = [created, ...(state.grants[created.userId] ?? [])];
      return json({ grant: created }, 201);
    }
    const rowMatch = /^\/api\/v1\/(role-assignments|grants)\/([^/]+)\/(revoke|expiry)$/u.exec(path);
    if (rowMatch) {
      const table = rowMatch[1] === "grants" ? state.grants : state.assignments;
      const row = Object.values(table)
        .flat()
        .find((item) => item.id === rowMatch[2]);
      if (row === undefined) {
        return json(
          {
            code:
              rowMatch[1] === "grants"
                ? "AUTHORIZATION_GRANT_NOT_FOUND"
                : "ROLE_ASSIGNMENT_NOT_FOUND",
          },
          404,
        );
      }
      if (rowMatch[3] === "revoke") row.revokedAt = NOW;
      else row.expiresAt = (body.expiresAt as string | null) ?? null;
      return rowMatch[3] === "revoke"
        ? new Response(null, { status: 204 })
        : json(rowMatch[1] === "grants" ? { grant: row } : { assignment: row });
    }
    return json({ code: "NOT_FOUND" }, 404);
  };

  server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown;
    if (typeof init?.body === "string" && init.body !== "") {
      body = JSON.parse(init.body);
    }
    const call: AccessCall = {
      body,
      method,
      path: url.pathname,
      search: url.searchParams,
      url: url.toString(),
    };
    calls.push(call);
    const held = holds.findIndex(
      (entry) =>
        matches(entry.path, url.pathname) &&
        (entry.method === undefined || entry.method === method),
    );
    if (held >= 0) {
      const [entry] = holds.splice(held, 1);
      await entry?.gate;
    }
    if (init?.signal?.aborted && options.ignoreAborts !== true) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    const custom = await server.respond?.(call);
    return custom ?? answer(call);
  }) as typeof fetch;
  return server;
}
