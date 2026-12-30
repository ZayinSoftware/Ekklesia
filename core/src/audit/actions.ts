/**
 * Core's security audit actions and their schemas (ADR 0080 §2–§4). Each action declares its
 * category, the version of its metadata schema, its retention class, the kind of thing it targets,
 * and exactly which metadata fields it carries. The writer refuses anything else, and a test asserts
 * every schema's fields, so a schema that would carry a forbidden kind of value (a secret, content,
 * profile data, or free text) is a visible review failure (§4).
 *
 * Only the actions Core writes today are here (Stage 2 implementation plan, task 8). Later tasks add
 * theirs as they are built; an action's schema only ever gains a new `actionVersion`, never a
 * reinterpretation.
 */

export const SECURITY_AUDIT_CATEGORIES = Object.freeze([
  "authentication",
  "account",
  "administration",
  "authorization",
  "protected",
  "emergency",
  "enrollment",
  "device",
  "module",
  "platform",
  "audit",
] as const);
export type SecurityAuditCategory = (typeof SECURITY_AUDIT_CATEGORIES)[number];

export const SECURITY_AUDIT_RETENTION_CLASSES = Object.freeze([
  "routine",
  "failure-detail",
  "administrative",
  "protected",
] as const);
export type SecurityAuditRetentionClass = (typeof SECURITY_AUDIT_RETENTION_CLASSES)[number];

export const SECURITY_AUDIT_ACTOR_KINDS = Object.freeze([
  "account",
  "device",
  "operator",
  "system",
  "module",
  "anonymous",
  "database",
] as const);
export type SecurityAuditActorKind = (typeof SECURITY_AUDIT_ACTOR_KINDS)[number];

export const SECURITY_AUDIT_AUTHORITIES = Object.freeze([
  "role",
  "grant",
  "relationship",
  "request",
  "emergency",
  "recovery",
  "setup",
  "operator",
  "self",
] as const);
export type SecurityAuditAuthority = (typeof SECURITY_AUDIT_AUTHORITIES)[number];

export const SECURITY_AUDIT_TARGET_KINDS = Object.freeze([
  "account",
  "role",
  "assignment",
  "grant",
  "permission",
  "invitation",
  "access-request",
  "emergency-grant",
  "appointment",
  "custodianship-gap",
  "device",
  "pairing-request",
  "module",
  "module-configuration",
  "installation",
  "audit",
] as const);
export type SecurityAuditTargetKind = (typeof SECURITY_AUDIT_TARGET_KINDS)[number];

export const SECURITY_AUDIT_OUTCOMES = Object.freeze(["succeeded", "refused", "failed"] as const);
export type SecurityAuditOutcome = (typeof SECURITY_AUDIT_OUTCOMES)[number];

/**
 * The kinds of value metadata may hold (ADR 0080 §2: "identifiers, enumerations, counts, and
 * booleans only"). There is deliberately no free-text kind.
 */
export type SecurityAuditMetadataField =
  | { readonly kind: "identifier"; readonly optional?: SecurityAuditMetadataOptionality }
  | { readonly kind: "count"; readonly optional?: SecurityAuditMetadataOptionality }
  | { readonly kind: "boolean"; readonly optional?: SecurityAuditMetadataOptionality }
  | {
      readonly kind: "enum";
      readonly values: readonly string[];
      readonly optional?: SecurityAuditMetadataOptionality;
    };

/**
 * Whether a metadata field may be absent: never (`false`, the default), always (`true`), or only on a
 * `refused` or `failed` record (`"unless-succeeded"`), which may come before the value is known, as a
 * `required` subject or permission may (ADR 0091).
 */
export type SecurityAuditMetadataOptionality = boolean | "unless-succeeded";

export interface SecurityAuditActionDefinition {
  readonly action: string;
  readonly category: SecurityAuditCategory;
  readonly actionVersion: number;
  readonly retentionClass: SecurityAuditRetentionClass;
  /** The target kind every record of this action names, or null for an action with no target. */
  readonly targetKind: SecurityAuditTargetKind | null;
  /**
   * Whether the record names the Account it concerns, and whether a permission is involved.
   * `required` binds a `succeeded` record; a `refused` or `failed` one may not know them yet (a
   * request refused before its body was read), so for those they are optional. `optional` never binds.
   */
  readonly subjectAccount: "required" | "optional" | "none";
  /**
   * As `subjectAccount`, and `"refusal"`: absent from a `succeeded` record, and optional on a
   * `refused` or `failed` one, which may name the permission the refusal was about (ADR 0091 §7).
   */
  readonly permission: "required" | "optional" | "none" | "refusal";
  readonly metadata: Readonly<Record<string, SecurityAuditMetadataField>>;
}

function action(definition: SecurityAuditActionDefinition): SecurityAuditActionDefinition {
  return Object.freeze({ ...definition, metadata: Object.freeze({ ...definition.metadata }) });
}

/**
 * The actions Core records today. `grant.create` and `grant.revoke` are ADR 0076 §9's names, kept as
 * they are (ADR 0080 §3). `platform_owner.grant` and `platform_owner.revoke` are the transitional
 * owner path's (ADR 0019), kept until that path is retired (ADR 0077, plan task 27).
 * `audit.verify.failed` is ADR 0080 §6's.
 */
export const CORE_SECURITY_AUDIT_ACTIONS = Object.freeze({
  "grant.create": action({
    action: "grant.create",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "grant",
    subjectAccount: "required",
    permission: "required",
    metadata: {},
  }),
  // ADR 0076 §4: an explicit, audited change of an existing grant's expiry, never a
  // revoke-and-recreate. Each bound is present when the grant had or now has one.
  "grant.expiry.change": action({
    action: "grant.expiry.change",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "grant",
    subjectAccount: "required",
    permission: "required",
    metadata: {
      fromExpiresAt: { kind: "identifier", optional: true },
      toExpiresAt: { kind: "identifier", optional: true },
    },
  }),
  "grant.revoke": action({
    action: "grant.revoke",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "grant",
    subjectAccount: "required",
    permission: "required",
    metadata: {},
  }),
  // Relationship grants (ADR 0076 §4 and §9, ADR 0096 §6): created and revoked by the module that
  // owns the relationship, which is the record's actor. The module's source reference is never
  // recorded; the grant is named by its id. An operator's or Core's revocation of one, a start-fresh
  // purge, is still `grant.revoke`.
  "grant.relationship.create": action({
    action: "grant.relationship.create",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "grant",
    subjectAccount: "required",
    permission: "required",
    metadata: {},
  }),
  "grant.relationship.revoke": action({
    action: "grant.relationship.revoke",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "grant",
    subjectAccount: "required",
    permission: "required",
    metadata: {},
  }),
  // Roles and their assignments (ADR 0076 §9, ADR 0087 §6). A role's name and description are free
  // text and never recorded (ADR 0080 §4): `role.update` names only what kind of change it was, and
  // the permission when the change is one. A role created with permissions records `role.create`,
  // then one `role.update` (`permission-added`) per permission, because a record names one.
  // A refused change (ADR 0091) may come before the role or the kind of change is known, so those are
  // required only of a succeeded record, and it may name the permission the refusal is about
  // (`permission: "refusal"`; `role.update` already names one when the change is about one).
  "role.create": action({
    action: "role.create",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "role",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      scopeType: { kind: "identifier", optional: true },
    },
  }),
  "role.update": action({
    action: "role.update",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "role",
    subjectAccount: "none",
    permission: "optional",
    metadata: {
      change: {
        kind: "enum",
        optional: "unless-succeeded",
        values: [
          "renamed",
          "description-changed",
          "permission-added",
          "permission-removed",
          "scope-type-changed",
        ],
      },
      scopeType: { kind: "identifier", optional: true },
    },
  }),
  "role.archive": action({
    action: "role.archive",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "role",
    subjectAccount: "none",
    permission: "refusal",
    metadata: {},
  }),
  "role.unarchive": action({
    action: "role.unarchive",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "role",
    subjectAccount: "none",
    permission: "refusal",
    metadata: {},
  }),
  // An assignment's scope is the envelope's scope field; an expiry is an ISO 8601 instant.
  "role.assign": action({
    action: "role.assign",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "assignment",
    subjectAccount: "required",
    permission: "refusal",
    metadata: {
      roleId: { kind: "identifier", optional: "unless-succeeded" },
      expiresAt: { kind: "identifier", optional: true },
    },
  }),
  "role.assignment.revoke": action({
    action: "role.assignment.revoke",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "assignment",
    subjectAccount: "required",
    permission: "refusal",
    metadata: {
      roleId: { kind: "identifier", optional: "unless-succeeded" },
    },
  }),
  "role.assignment.expiry.change": action({
    action: "role.assignment.expiry.change",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "assignment",
    subjectAccount: "required",
    permission: "refusal",
    metadata: {
      roleId: { kind: "identifier", optional: "unless-succeeded" },
      fromExpiresAt: { kind: "identifier", optional: true },
      toExpiresAt: { kind: "identifier", optional: true },
    },
  }),
  // The startup comparison of the registry with the permission records (ADR 0076 §11, ADR 0087 §2).
  // `system` actor, with the start's correlation id, which the module records of ADR 0086 share and
  // which carry the module versions. `moduleId` is absent for Core's own permissions.
  "permission.registered": action({
    action: "permission.registered",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
    },
  }),
  "permission.dormant": action({
    action: "permission.dormant",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
    },
  }),
  "permission.returned": action({
    action: "permission.returned",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
    },
  }),
  "permission.declaration.expanded": action({
    action: "permission.declaration.expanded",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
    },
  }),
  // ADR 0087 §2: what waits for review (a return or an expansion) is now another module version or
  // description, with the same meaning. Recorded so the write is described; nothing reactivates.
  "permission.pending.refreshed": action({
    action: "permission.pending.refreshed",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
    },
  }),
  // ADR 0087 §2: a narrowing applied at once, or a pending expansion the module withdrew.
  "permission.declaration.narrowed": action({
    action: "permission.declaration.narrowed",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
      pendingCleared: { kind: "boolean" },
    },
  }),
  // ADR 0087 §8, ADR 0089: the host operator's return of a dormant or pending permission to active,
  // under what its approved and current declarations have in common. `operator` actor. The
  // compatibility facts of ADR 0076 §11, as enumerations, counts, and booleans, within the store's
  // 16 metadata keys: the state it left; the approved and the current baselines (the active one is
  // the stricter); how many scope types and `implies` targets were dropped (approved, no longer
  // declared) and left pending (declared, never approved), from which a narrowing and a pending
  // expansion follow; whether the description changed; and how many roles, live grants, and live
  // role assignments hold it. Versions are carried as `module.discovered` carries them
  // (`recordedModuleVersion`): the approved declaration's and the one installed now, absent for
  // Core. Never a description, a scope type, or a permission id beyond the record's own.
  "permission.reactivate": action({
    action: "permission.reactivate",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
      fromState: { kind: "enum", values: ["dormant", "pending_review"] },
      approvedBaseline: { kind: "enum", values: ["public", "authenticated", "restricted"] },
      currentBaseline: { kind: "enum", values: ["public", "authenticated", "restricted"] },
      scopesDropped: { kind: "count" },
      scopesPending: { kind: "count" },
      impliesDropped: { kind: "count" },
      impliesPending: { kind: "count" },
      descriptionChanged: { kind: "boolean" },
      approvedVersion: { kind: "identifier", optional: true },
      approvedVersionSha256: { kind: "identifier", optional: true },
      approvedBuild: { kind: "identifier", optional: true },
      approvedBuildSha256: { kind: "identifier", optional: true },
      currentVersion: { kind: "identifier", optional: true },
      currentVersionSha256: { kind: "identifier", optional: true },
      currentBuild: { kind: "identifier", optional: true },
      currentBuildSha256: { kind: "identifier", optional: true },
      roles: { kind: "count" },
      grants: { kind: "count" },
      assignments: { kind: "count" },
    },
  }),
  // ADR 0076 §11 and ADR 0093 (task 17c): the host operator approves a pending expansion of an
  // active permission. Who: the `operator` actor; what: what the expansion adds, in counts, and the
  // holders it reaches: `roles`, `grants`, and `assignments` are the live references naming it, as
  // `permission.reactivate` counts them, and `accounts` the distinct Accounts that hold it under the
  // accepted declaration, directly or through a permission that implies it. Never a description,
  // scope type, or `implies` target.
  // Version 2 (ADR 0096 §7): `relationshipGrantsAdded`, whether accepting lets the module create
  // relationship grants of the permission. Version 1 records, before it, have no such field.
  "permission.declaration.accept": action({
    action: "permission.declaration.accept",
    category: "authorization",
    actionVersion: 2,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
      approvedBaseline: { kind: "enum", values: ["public", "authenticated", "restricted"] },
      acceptedBaseline: { kind: "enum", values: ["public", "authenticated", "restricted"] },
      scopesAdded: { kind: "count" },
      impliesAdded: { kind: "count" },
      relationshipGrantsAdded: { kind: "boolean" },
      descriptionChanged: { kind: "boolean" },
      approvedVersion: { kind: "identifier", optional: true },
      approvedVersionSha256: { kind: "identifier", optional: true },
      approvedBuild: { kind: "identifier", optional: true },
      approvedBuildSha256: { kind: "identifier", optional: true },
      acceptedVersion: { kind: "identifier", optional: true },
      acceptedVersionSha256: { kind: "identifier", optional: true },
      acceptedBuild: { kind: "identifier", optional: true },
      acceptedBuildSha256: { kind: "identifier", optional: true },
      roles: { kind: "count" },
      grants: { kind: "count" },
      assignments: { kind: "count" },
      accounts: { kind: "count" },
    },
  }),
  // ADR 0076 §11 "start fresh", ADR 0093: the host operator removes a suspended permission from
  // every role and revokes every grant of it, then reactivates it with no holders. Each removal and
  // revocation has its own `role.update` and `grant.revoke`; this record names the whole, in counts.
  "permission.dormant.purge": action({
    action: "permission.dormant.purge",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
      fromState: { kind: "enum", values: ["dormant", "pending_review"] },
      rolesRemoved: { kind: "count" },
      grantsRevoked: { kind: "count" },
      relationshipGrantsRevoked: { kind: "count" },
      assignmentsAffected: { kind: "count" },
    },
  }),
  // ADR 0095 §3 (review of #254): a host operation (reactivating, starting fresh, or accepting an
  // expansion) that newly makes a module's scope type acceptable to the two management permissions,
  // and with it revives preserved scoped management there. One record per operation, in its
  // transaction, beside its per-permission records (same correlation id), with counts deduplicated
  // across every permission it changed: never an Account, a scope, or a scope type.
  "permission.management.restored": action({
    action: "permission.management.restored",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: null,
    subjectAccount: "none",
    permission: "none",
    metadata: {
      operation: { kind: "enum", values: ["reactivate", "start-fresh", "accept-expansion"] },
      scopeTypes: { kind: "count" },
      rolesAssignGrants: { kind: "count" },
      rolesAssignAssignments: { kind: "count" },
      grantsManageGrants: { kind: "count" },
      grantsManageAssignments: { kind: "count" },
      accounts: { kind: "count" },
      relationshipGrants: { kind: "count" },
      relationshipAccounts: { kind: "count" },
      archivedRoleAssignments: { kind: "count" },
      deactivatedAccounts: { kind: "count" },
    },
  }),
  // ADR 0076 §11 "keep dormant", ADR 0093: an administrator (`roles.manage`) reviewed a suspended
  // permission and kept it so. Nothing changes; this records the decision and the facts shown, in
  // counts: the baseline it would have; `roles`, `grants`, and `assignments` are the live
  // references naming it, as `permission.reactivate` counts them; `accounts` are the distinct
  // Accounts that would hold it, directly or through a permission that implies it, of which
  // `indirectAccounts` only indirectly.
  "permission.dormant.keep": action({
    action: "permission.dormant.keep",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "permission",
    subjectAccount: "none",
    permission: "required",
    metadata: {
      moduleId: { kind: "identifier", optional: true },
      state: { kind: "enum", values: ["dormant", "pending_review"], optional: "unless-succeeded" },
      baseline: {
        kind: "enum",
        values: ["public", "authenticated", "restricted"],
        optional: "unless-succeeded",
      },
      roles: { kind: "count", optional: "unless-succeeded" },
      grants: { kind: "count", optional: "unless-succeeded" },
      assignments: { kind: "count", optional: "unless-succeeded" },
      accounts: { kind: "count", optional: "unless-succeeded" },
      indirectAccounts: { kind: "count", optional: "unless-succeeded" },
    },
  }),
  // Account status (ADR 0080 §3's `account` row, ADR 0088 §6): the operator's command, as
  // `operator`, with the Account as subject and target. Ending sessions is recorded with how many
  // and why, never which.
  "account.deactivated": action({
    action: "account.deactivated",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  // ADR 0076 §8 and §9, ADR 0092: someone viewed another Account's access, as its effective-access
  // listing or one permission's explanation (which names the permission). Recorded before the answer
  // is sent, in its own transaction: an inspection that cannot be recorded is not answered.
  "access.inspect": action({
    action: "access.inspect",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "optional",
    metadata: {
      view: { kind: "enum", values: ["effective-access", "explanation"] },
    },
  }),
  // ADR 0097 §3: a manager's or inspector's exact sign-in-email lookup. Only the actor and whether
  // it found an Account: never the address, any form of it, or the Account found, which together
  // with the time would record which address was searched.
  "account.lookup": action({
    action: "account.lookup",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: null,
    subjectAccount: "none",
    permission: "none",
    metadata: {
      found: { kind: "boolean", optional: "unless-succeeded" },
    },
  }),
  // ADR 0097 §2: a read of the platform owner's Account directory, a page (`list`) or one Account
  // (`detail`). A list names no Account, and records no search text; a detail read that found its
  // Account names it, by the identifier its own path gave. Each operation's own fields are checked by
  // the caller (`core/src/account/directory.ts`); here every one but `operation` is optional.
  "account.directory.read": action({
    action: "account.directory.read",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "optional",
    permission: "none",
    metadata: {
      operation: { kind: "enum", values: ["list", "detail"], optional: "unless-succeeded" },
      searched: { kind: "boolean", optional: true },
      statusFiltered: { kind: "boolean", optional: true },
      returned: { kind: "count", optional: true },
      found: { kind: "boolean", optional: true },
    },
  }),
  "account.reactivated": action({
    action: "account.reactivated",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "account.sessions.end": action({
    action: "account.sessions.end",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {
      sessions: { kind: "count" },
      reason: { kind: "enum", values: ["deactivated"] },
    },
  }),
  // ADR 0102 §15 (S12): compromise recovery's credential commands, run by the host operator. Each
  // concerns the whole installation, so it names no Account and no target identifier: only how many
  // sessions, Accounts, tokens, and password credentials it changed. Never a hash, a token, a
  // session, or the Accounts concerned: the account table's capture still records each changed
  // password as its own `auth.password.changed`, which only the table writes.
  "account.sessions.end-all": action({
    action: "account.sessions.end-all",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      sessions: { kind: "count" },
      accounts: { kind: "count" },
      verifications: { kind: "count" },
      reason: { kind: "enum", values: ["recovery"] },
    },
  }),
  "account.password.invalidate-all": action({
    action: "account.password.invalidate-all",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      credentials: { kind: "count" },
      accounts: { kind: "count" },
      reason: { kind: "enum", values: ["recovery"] },
    },
  }),
  // The host operator's reset of a platform owner's password at the server's terminal (ADR 0117 §7),
  // through Better Auth's own reset: how many of the owner's sessions and outstanding reset tokens it
  // ended, and why the operator ran it. Never the password, a hash, or a token.
  "account.password.operator-reset": action({
    action: "account.password.operator-reset",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {
      sessions: { kind: "count" },
      resetTokens: { kind: "count" },
      reason: { kind: "enum", values: ["lost-access", "compromise"] },
    },
  }),
  "platform_owner.grant": action({
    action: "platform_owner.grant",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "platform_owner.revoke": action({
    action: "platform_owner.revoke",
    category: "authorization",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  // Boundary records (ADR 0080 §5): outcomes with nothing committed, written after the response by
  // the API's boundary recorder, best effort and flood-bounded. A failed sign-in names the Account
  // only when the address has one; before encryption is activated it never carries any form of the
  // address (ADR 0083).
  "auth.signin.failed": action({
    action: "auth.signin.failed",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "failure-detail",
    targetKind: "account",
    subjectAccount: "optional",
    permission: "none",
    metadata: {},
  }),
  "auth.signout": action({
    action: "auth.signout",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "routine",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "auth.sessions.revoke": action({
    action: "auth.sessions.revoke",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "routine",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    // Which of Better Auth's revoke endpoints: one session, every session, or every other one. Never
    // the revoked session's token, which `/revoke-session` takes in its body.
    metadata: { which: { kind: "enum", values: ["one", "all", "others"] } },
  }),
  // ADR 0101 §7: the password policy refused a new password. Reported once per attempt by the
  // password seam, through the identity runtime's hook, never derived from a response. The reason is
  // one outcome class, never the password, a hash, a prefix, or a matched entry. It names the Account
  // when the path does (a reset or a change), and never the address of an Account being created.
  "auth.password.refused": action({
    action: "auth.password.refused",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "failure-detail",
    targetKind: "account",
    subjectAccount: "optional",
    permission: "none",
    metadata: {
      reason: { kind: "enum", values: ["length", "common", "predictable", "compromised"] },
    },
  }),
  // ADR 0101 §7 (decision E): an accepted password whose optional breach check degraded, so it was
  // judged by the local checks alone. Reported once per evaluation by the password seam, including a
  // degraded outcome reused from a handoff. One cause class, never a prefix, a URL, or anything
  // derived from the password; the Account when the path names one.
  "auth.password.check.degraded": action({
    action: "auth.password.check.degraded",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "failure-detail",
    targetKind: "account",
    subjectAccount: "optional",
    permission: "none",
    metadata: {
      cause: { kind: "enum", values: ["timeout", "unavailable", "invalid-response", "busy"] },
    },
  }),
  // Written by the capture triggers for Better Auth's own writes (ADR 0080 §5's table path), and by
  // the operator's terminal reset (ADR 0117 §7), whose records describe those writes so the triggers
  // stay silent about them: the actor is then the operator, never the owner or an anonymous requester.
  "auth.password.changed": action({
    action: "auth.password.changed",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "auth.password.reset.request": action({
    action: "auth.password.reset.request",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "routine",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "auth.token.refused": action({
    action: "auth.token.refused",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "failure-detail",
    targetKind: null,
    subjectAccount: "none",
    permission: "none",
    // Which kind of token, never the token.
    metadata: { purpose: { kind: "enum", values: ["password-reset", "email-verification"] } },
  }),
  "audit.records.suppressed": action({
    action: "audit.records.suppressed",
    category: "audit",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "audit",
    subjectAccount: "none",
    permission: "none",
    // Per action and window: how many boundary records the flood bounds held back, and how many could
    // not be written at all (ADR 0080 §5).
    metadata: {
      forAction: { kind: "identifier" },
      suppressed: { kind: "count" },
      lost: { kind: "count" },
      windowSeconds: { kind: "count" },
    },
  }),
  "audit.verify.failed": action({
    action: "audit.verify.failed",
    category: "audit",
    // Version 2 adds why a verification failed when the chain itself recomputes: changed
    // protections, a detected restore, and legacy rows never imported (#209). Version 1 records
    // hold the three chain counts and `firstSeq` only. Version 3 adds what checkpoints and anchors
    // showed (plan task 12): links rewritten, and links an anchor proves existed but are gone.
    actionVersion: 3,
    retentionClass: "administrative",
    targetKind: "audit",
    subjectAccount: "none",
    permission: "none",
    // Counts, a boolean, and the first sequence number involved: never a record's content.
    metadata: {
      altered: { kind: "count" },
      missing: { kind: "count" },
      removedOrReordered: { kind: "count" },
      protectionProblems: { kind: "count" },
      restoreDetected: { kind: "boolean" },
      legacyNotImported: { kind: "count" },
      rewritten: { kind: "count" },
      truncated: { kind: "count" },
      firstSeq: { kind: "count", optional: true },
    },
  }),
  // Checkpoints, anchors, and restores (ADR 0080 §3's `audit` row and §6; plan task 12). An automatic
  // checkpoint writes no `audit.checkpoint` record: the checkpoint row is the record, and a record per
  // checkpoint would itself be sealed, so there would always be a new link to checkpoint.
  "audit.restore.detected": action({
    action: "audit.restore.detected",
    category: "audit",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "audit",
    subjectAccount: "none",
    permission: "none",
    // How it was found, and what is known, as a lower bound: the restored head, how far the
    // surviving anchor reaches and when it was made, and where the two last agree. Never a record's
    // content, which is unknown.
    metadata: {
      evidence: { kind: "enum", values: ["cluster", "anchor"] },
      rebaselined: { kind: "boolean", optional: true },
      recordsRewritten: { kind: "count", optional: true },
      databaseHead: { kind: "count", optional: true },
      anchorSeq: { kind: "count", optional: true },
      anchorAt: { kind: "identifier", optional: true },
      anchorKind: {
        kind: "enum",
        values: [
          "host-checkpoint-file",
          "host-retained-checkpoint-file",
          "checkpoint-file-copy",
          "export",
          "printed-reference",
        ],
        optional: true,
      },
      consistentThrough: { kind: "count", optional: true },
      missingAtLeast: { kind: "count", optional: true },
    },
  }),
  "audit.gap.acknowledge": action({
    action: "audit.gap.acknowledge",
    category: "audit",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "audit",
    subjectAccount: "none",
    permission: "none",
    // `causedBy` names the `audit.restore.detected` record. The reason is a code: free text waits for
    // sealed justifications (ADR 0081, plan task 52). Acknowledging changes no evidence.
    metadata: {
      reason: { kind: "enum", values: ["restored-from-backup", "investigated", "other"] },
      anchorSeq: { kind: "count", optional: true },
    },
  }),
  "audit.signing-key.register": action({
    action: "audit.signing-key.register",
    category: "audit",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "audit",
    subjectAccount: "none",
    permission: "none",
    // Informational only (ADR 0080 §6): a key named here is never trusted because it is named here.
    // The public key, in hex, lets a verifier match it against a fingerprint kept elsewhere.
    metadata: { keyId: { kind: "identifier" }, publicKey: { kind: "identifier" } },
  }),
  "audit.signing-key.suspect": action({
    action: "audit.signing-key.suspect",
    category: "audit",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "audit",
    subjectAccount: "none",
    permission: "none",
    // ADR 0080 A8's necessary part (ADR 0102 §15, decision C2; slice S12-2): the key suspected
    // exposed, from when (`from`, as a checkpoint's time is written), and how many evidence files were
    // given and how many of the key's checkpoints they held. Informational: only the marker on the
    // audit worker's host is applied, since anyone holding the database role could write this.
    metadata: {
      keyId: { kind: "identifier" },
      from: { kind: "identifier" },
      evidence: { kind: "count" },
      held: { kind: "count" },
    },
  }),
  "audit.export": action({
    action: "audit.export",
    category: "audit",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "audit",
    subjectAccount: "none",
    permission: "none",
    // What the export held: counts and the head, never a filter value or a record.
    metadata: {
      links: { kind: "count" },
      records: { kind: "count" },
      checkpoints: { kind: "count" },
      head: { kind: "count", optional: true },
    },
  }),
  // The event log's operator actions and the dispatcher's own conversions (ADR 0075 §3, ADR 0080 §3's
  // `platform` row, ADR 0085 §4.6; plan task 11). Each is written by its delivery transition, in the
  // transaction that made the change (`core/drizzle/0014_event_delivery.sql`): the caller's envelope
  // supplies only who acted, and the transition sets the target, subject, and metadata from what it
  // did. ADR 0080 names `events.stream.skip`, `events.consumer.convert`, and `events.rebaseline`;
  // task 11 adds the records of the other operator actions (retry, pause, resume, and a request to
  // reconcile), so every operator change to delivery state is recorded. A record shows the change was
  // made through Core's transition; it does not prove who asked (ADR 0085 §4.6).
  "events.stream.skip": action({
    action: "events.stream.skip",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "optional",
    permission: "none",
    // The subscription and the one version skipped: never a payload.
    metadata: { subscription: { kind: "identifier" }, version: { kind: "count" } },
  }),
  "events.stream.retry": action({
    action: "events.stream.retry",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "optional",
    permission: "none",
    metadata: { subscription: { kind: "identifier" }, version: { kind: "count" } },
  }),
  "events.consumer.convert": action({
    action: "events.consumer.convert",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "optional",
    permission: "none",
    metadata: {
      subscription: { kind: "identifier" },
      reason: { kind: "enum", values: ["version-bound", "time-ceiling"] },
      fromVersion: { kind: "count" },
      throughVersion: { kind: "count" },
    },
  }),
  "events.consumer.pause": action({
    action: "events.consumer.pause",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: { subscription: { kind: "identifier" } },
  }),
  "events.consumer.resume": action({
    action: "events.consumer.resume",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      subscription: { kind: "identifier" },
      previousReason: { kind: "enum", values: ["failing", "deferred-limit", "operator"] },
    },
  }),
  "events.consumer.reconcile": action({
    action: "events.consumer.reconcile",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: { subscription: { kind: "identifier" } },
  }),
  "events.rebaseline": action({
    action: "events.rebaseline",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    // Why, and how many consumers and events it covered: counts only.
    metadata: {
      reason: { kind: "enum", values: ["restore-detected", "restore", "repair", "other"] },
      consumers: { kind: "count" },
      events: { kind: "count" },
    },
  }),
  // Devices (ADR 0080 §3's `device` row; plan task 13). Each is the service record of the store's
  // own transaction, so the change and its record commit together (§5: pairing approval and
  // revocation must). A pairing request is anonymous: it names no Account and no permission until
  // someone approves it. The pairing request and the device are the targets; who approved, completed,
  // or revoked is the actor, which outlives the Account (§8: records are pseudonymized, never
  // deleted with it).
  "device.pairing.request": action({
    action: "device.pairing.request",
    category: "device",
    actionVersion: 1,
    retentionClass: "routine",
    targetKind: "pairing-request",
    subjectAccount: "none",
    permission: "none",
    metadata: {},
  }),
  "device.pairing.approve": action({
    action: "device.pairing.approve",
    category: "device",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "pairing-request",
    subjectAccount: "none",
    // The display permission the approval chose, and the module whose display it opens. A platform
    // display approved with no module yet holds neither (ADR 0065).
    permission: "optional",
    metadata: { moduleId: { kind: "identifier", optional: true } },
  }),
  "device.pairing.complete": action({
    action: "device.pairing.complete",
    category: "device",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "device",
    subjectAccount: "none",
    permission: "optional",
    // The approved request this device was minted from: an identifier, never its code.
    metadata: { pairingRequestId: { kind: "identifier" } },
  }),
  "device.revoke": action({
    action: "device.revoke",
    category: "device",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "device",
    subjectAccount: "none",
    permission: "none",
    // How many active permissions the revocation ended with the device.
    metadata: { permissionsRevoked: { kind: "count" } },
  }),
  "device.permission.grant": action({
    action: "device.permission.grant",
    category: "device",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "device",
    subjectAccount: "none",
    permission: "required",
    metadata: {},
  }),
  "device.permission.revoke": action({
    action: "device.permission.revoke",
    category: "device",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "device",
    subjectAccount: "none",
    permission: "required",
    metadata: {},
  }),
  // The device store's housekeeping (ADR 0086 §1): one record per sweep that deleted anything, in a
  // transaction holding only that deletion. Counts only, never a code or an id.
  "device.pairing.purge": action({
    action: "device.pairing.purge",
    category: "device",
    actionVersion: 1,
    retentionClass: "routine",
    targetKind: null,
    subjectAccount: "none",
    permission: "none",
    // Requests that expired unapproved, approved ones never claimed, and consumed ones, each a
    // day past their window where the sweep's rule says so.
    metadata: {
      expired: { kind: "count" },
      unclaimed: { kind: "count" },
      consumed: { kind: "count" },
    },
  }),
  // Device refusals (ADR 0080 §3: "Boundary for refusals"): best effort, after the response, and
  // flood-bounded, because a refused request committed nothing to record with. A refused approval
  // names the administrator; a refused claim or credential is anonymous, and names nothing the
  // caller presented (never a code, a claim secret, or a credential).
  "device.pairing.refused": action({
    action: "device.pairing.refused",
    category: "device",
    actionVersion: 1,
    retentionClass: "failure-detail",
    targetKind: "pairing-request",
    subjectAccount: "none",
    permission: "none",
    metadata: { step: { kind: "enum", values: ["approve", "claim"] } },
  }),
  "device.credential.refused": action({
    action: "device.credential.refused",
    category: "device",
    actionVersion: 1,
    retentionClass: "failure-detail",
    targetKind: "device",
    subjectAccount: "none",
    permission: "none",
    metadata: {},
  }),
  // Modules (ADR 0080 §3's `module` row). Enablement and configuration are service records in the
  // change's transaction (§5). A configuration change names the changed keys and never a value; the
  // envelope's metadata holds scalars only (§2), so a save writes one record per changed key, all
  // with the same correlation id. Secrets are not stored (ADR 0047), so they never appear at all.
  "module.enable": action({
    action: "module.enable",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {},
  }),
  "module.disable": action({
    action: "module.disable",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {},
  }),
  "module.configuration.change": action({
    action: "module.configuration.change",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module-configuration",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      key: { kind: "identifier" },
      change: { kind: "enum", values: ["set", "cleared"] },
    },
  }),
  // Installing, updating and removing modules from the Dashboard (ADR 0143 §3). The request is recorded before
  // the server is asked, and names the package that was approved; one that can't be recorded isn't
  // asked. The result is recorded by the API that runs after the change (`system`), once, under the
  // request's id. A request with no result is one the server never finished, or whose week is over.
  "module.change.request": action({
    action: "module.change.request",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      requestId: { kind: "identifier" },
      change: { kind: "enum", values: ["install", "update", "remove", "restart"] },
      version: { kind: "identifier", optional: true },
      versionSha256: { kind: "identifier", optional: true },
      build: { kind: "identifier", optional: true },
      buildSha256: { kind: "identifier", optional: true },
      packageSha256: { kind: "identifier", optional: true },
    },
  }),
  "module.change.result": action({
    action: "module.change.result",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      requestId: { kind: "identifier" },
      change: { kind: "enum", values: ["install", "update", "remove", "restart"] },
    },
  }),
  // Someone had the server look for modules' releases again. It changes nothing.
  "module.look": action({
    action: "module.look",
    category: "module",
    actionVersion: 1,
    retentionClass: "routine",
    targetKind: null,
    subjectAccount: "none",
    permission: "none",
    metadata: {},
  }),
  // The module inventory's reconciliation (ADR 0080 §3's `module` row, ADR 0086 §2–§3): what
  // changed since the last recorded inventory. `system` at startup; an Account for a live install
  // later. A version is carried as its release and its build metadata, separately, because
  // identifiers do not admit `+`; a part too long to be an identifier is carried as its SHA-256 in a
  // `…Sha256` field instead. Exactly one of each pair is present (`recordedModuleVersion`).
  "module.discovered": action({
    action: "module.discovered",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      version: { kind: "identifier", optional: true },
      versionSha256: { kind: "identifier", optional: true },
      build: { kind: "identifier", optional: true },
      buildSha256: { kind: "identifier", optional: true },
    },
  }),
  "module.removed": action({
    action: "module.removed",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      version: { kind: "identifier", optional: true },
      versionSha256: { kind: "identifier", optional: true },
      build: { kind: "identifier", optional: true },
      buildSha256: { kind: "identifier", optional: true },
    },
  }),
  "module.version.changed": action({
    action: "module.version.changed",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      fromVersion: { kind: "identifier", optional: true },
      fromVersionSha256: { kind: "identifier", optional: true },
      fromBuild: { kind: "identifier", optional: true },
      fromBuildSha256: { kind: "identifier", optional: true },
      toVersion: { kind: "identifier", optional: true },
      toVersionSha256: { kind: "identifier", optional: true },
      toBuild: { kind: "identifier", optional: true },
      toBuildSha256: { kind: "identifier", optional: true },
    },
  }),
  "module.blocked": action({
    action: "module.blocked",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      reason: {
        kind: "enum",
        values: [
          "required_dependency_disabled",
          "required_dependency_blocked",
          "configuration_missing",
          "configuration_invalid",
          "secret_missing",
          "storage_unavailable",
        ],
      },
    },
  }),
  "module.unblocked": action({
    action: "module.unblocked",
    category: "module",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "module",
    subjectAccount: "none",
    permission: "none",
    // The reason it had been blocked for.
    metadata: {
      reason: {
        kind: "enum",
        values: [
          "required_dependency_disabled",
          "required_dependency_blocked",
          "configuration_missing",
          "configuration_invalid",
          "secret_missing",
          "storage_unavailable",
        ],
      },
    },
  }),
  // The platform's migration run (ADR 0080 §3's `platform` row): an operator applied it, through
  // `pnpm migrations:apply`. One record per applied migration, in the run's own transaction, so a run
  // that rolls back records nothing.
  "migrations.apply": action({
    action: "migrations.apply",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      moduleId: { kind: "identifier" },
      migration: { kind: "identifier" },
    },
  }),
  // Installation settings (ADR 0102 §9, §10). The installation's own settings, changed by its
  // platform owner. Each is the service record of the store's own transaction, so the change and its
  // record commit together, and an unchanged save records nothing. Never a value: not the church's
  // name, not a logo's bytes, digest, or type (ADR 0080 §4). The mail settings' actions (S5) follow,
  // under the same rule of never a value but recorded by their own transition protocol (below).
  "settings.identity.update": action({
    action: "settings.identity.update",
    category: "administration",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    // Which of the church's name, its logo, or the sidebar's choice changed, and whether it was set
    // or cleared. One record per changed field. The sidebar's choice is always set, never cleared.
    metadata: {
      field: { kind: "enum", values: ["name", "logo", "sidebar"] },
      change: { kind: "enum", values: ["set", "cleared"] },
    },
  }),
  // Dashboard mail's transition protocol (ADR 0107, D3; ADR 0102 §10). The intent is committed
  // before a change can be used, and the result after it was applied or abandoned. Each names its
  // change by a random id, which is also its idempotency key, so a change has at most one of each.
  // Neither carries a host, port, address, username, password, or anything derived from them; the
  // revisions are random ids, never computed from the document.
  "settings.mail.update": action({
    action: "settings.mail.update",
    category: "administration",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      changeId: { kind: "identifier" },
      fromRevision: { kind: "identifier" },
      kind: { kind: "enum", values: ["configure", "update", "clear", "confirm"] },
      password: { kind: "enum", values: ["set", "cleared", "unchanged"] },
      relayChanged: { kind: "boolean" },
      portChanged: { kind: "boolean" },
      securityChanged: { kind: "boolean" },
      usernameChanged: { kind: "boolean" },
      senderChanged: { kind: "boolean" },
      senderNameChanged: { kind: "boolean" },
      greetingChanged: { kind: "boolean" },
    },
  }),
  // Succeeded: applied. Failed with `intent-not-committed` or `discarded`: abandoned, and that change
  // can never authorize a configuration.
  "settings.mail.update.result": action({
    action: "settings.mail.update.result",
    category: "administration",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      changeId: { kind: "identifier" },
      kind: { kind: "enum", values: ["configure", "update", "clear", "confirm"] },
    },
  }),
  // The owner's test message (ADR 0107 §5, D6). The attempt is recorded before anything connects and
  // the result once the one attempt is over, linked by a random attempt id that is also each record's
  // idempotency key. Neither names the recipient, the relay, or anything else from the settings. An
  // attempt with no result was interrupted: its outcome is unknown, and nothing retries it.
  "settings.mail.test": action({
    action: "settings.mail.test",
    category: "administration",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      attemptId: { kind: "identifier" },
      source: { kind: "enum", values: ["host", "dashboard"] },
      // Dashboard mail's revision, or `none` for host-configured mail.
      revision: { kind: "identifier" },
    },
  }),
  // Succeeded: accepted by the relay, which is not a delivery to the inbox. Failed, with the result as
  // its reason: rejected, not-sent (nothing reached a relay: no connection, or the settings changed
  // after the attempt was recorded) or unknown (connected, then failed or timed out, so the relay may
  // have accepted it).
  "settings.mail.test.result": action({
    action: "settings.mail.test.result",
    category: "administration",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      attemptId: { kind: "identifier" },
      result: { kind: "enum", values: ["accepted", "rejected", "not-sent", "unknown"] },
      code: {
        kind: "enum",
        values: [
          "none",
          "MAIL_MESSAGE_INVALID",
          "MAIL_NOT_CONFIGURED",
          "MAIL_PROVIDER_UNAVAILABLE",
          "MAIL_RECIPIENT_INVALID",
          "MAIL_REJECTED",
          "MAIL_SEND_FAILED",
          "MAIL_SETTINGS_CHANGED",
        ],
      },
    },
  }),
  // An owner had this server open the guided setup from the Dashboard (ADR 0135 §8), where the
  // installation can be moved, and its backups and recovery kit changed. Recorded before the server is
  // asked. Failed: the password that was given again was wrong, or there had been too many of those.
  "settings.setup.open": action({
    action: "settings.setup.open",
    category: "administration",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {},
  }),
  // Platform encryption's keys (ADR 0081 §10; plan tasks 50 and 51). Never a key, a wrapped key, a
  // value, an envelope, or whose data it is: a domain names a kind of data, such as
  // `core:audit.justification`. A single decryption is not recorded (§10): who was allowed to read is,
  // elsewhere.
  "encryption.root.create": action({
    action: "encryption.root.create",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      version: { kind: "count" },
      provider: { kind: "enum", values: ["local"] },
      // SHA-256 of 256 random bits under a label of its own: it names the key and reveals nothing.
      fingerprint: { kind: "identifier" },
    },
  }),
  // A new root key in place of the last one: every domain key was wrapped again under it (§9). The
  // last one is kept, because backups still need it.
  "encryption.root.rotate": action({
    action: "encryption.root.rotate",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      version: { kind: "count" },
      previousVersion: { kind: "count" },
      provider: { kind: "enum", values: ["local"] },
      fingerprint: { kind: "identifier" },
      domainKeys: { kind: "count" },
    },
  }),
  // A domain's first domain key, data key, or a field's lookup key. Version 1 had no lookup key. A
  // subject's, record's, or object's key is not recorded here, only when it is destroyed.
  "encryption.key.create": action({
    action: "encryption.key.create",
    category: "platform",
    actionVersion: 2,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      keyId: { kind: "identifier" },
      purpose: { kind: "enum", values: ["domain", "data", "lookup"] },
      domain: { kind: "identifier" },
      dataClass: { kind: "enum", values: ["personal", "sensitive", "safeguarding"] },
      version: { kind: "count" },
    },
  }),
  // A new data key in place of one that reached its limit of uses, or a year (ADR 0081 §2 and §3), or
  // a new domain key in place of one an operator rotated.
  "encryption.key.rotate": action({
    action: "encryption.key.rotate",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      keyId: { kind: "identifier" },
      purpose: { kind: "enum", values: ["domain", "data"] },
      domain: { kind: "identifier" },
      dataClass: { kind: "enum", values: ["personal", "sensitive", "safeguarding"] },
      version: { kind: "count" },
    },
  }),
  // A key destroyed for good, and its entry in the destroyed-key ledger, whole, so that the audit is
  // one of the ledger's copies (ADR 0081 §9, ADR 0083 §1). Never whose key it was, nor for which deletion:
  // that would join the keys one deletion destroyed.
  "encryption.key.destroy": action({
    action: "encryption.key.destroy",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      keyId: { kind: "identifier" },
      purpose: {
        kind: "enum",
        values: ["domain", "data", "subject", "record", "object", "lookup"],
      },
      domain: { kind: "identifier" },
      dataClass: { kind: "enum", values: ["personal", "sensitive", "safeguarding"] },
      holdCheck: { kind: "enum", values: ["no-hold"] },
      sequence: { kind: "count" },
      destroyedAt: { kind: "identifier" },
      previousHead: { kind: "identifier" },
      chainHead: { kind: "identifier" },
      seal: { kind: "identifier" },
    },
  }),
  // Moving one field's stored values to the current keys (ADR 0081 §7 and §9): how many, never which.
  "encryption.reencrypt.start": action({
    action: "encryption.reencrypt.start",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      jobId: { kind: "identifier" },
      domain: { kind: "identifier" },
      dataClass: { kind: "enum", values: ["personal", "sensitive", "safeguarding"] },
      field: { kind: "identifier" },
    },
  }),
  "encryption.reencrypt.complete": action({
    action: "encryption.reencrypt.complete",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      jobId: { kind: "identifier" },
      domain: { kind: "identifier" },
      dataClass: { kind: "enum", values: ["personal", "sensitive", "safeguarding"] },
      field: { kind: "identifier" },
      examined: { kind: "count" },
      reencrypted: { kind: "count" },
    },
  }),
  // The ledger's copies did not match and were made to, or a restored backup had brought back keys
  // that were destroyed, and they were erased again (ADR 0081 §9).
  "encryption.ledger.reconcile": action({
    action: "encryption.ledger.reconcile",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      sequence: { kind: "count" },
      chainHead: { kind: "identifier" },
      fileRepaired: { kind: "boolean" },
      databaseRepaired: { kind: "boolean" },
      keysErased: { kind: "count" },
    },
  }),
  // Critical (ADR 0081 §9). No copy of the ledger can be trusted to hold every destruction, so
  // encrypted data is unavailable: always `failed`. A boundary record, like the two failures below.
  "encryption.ledger.rollback": action({
    action: "encryption.ledger.rollback",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      sequence: { kind: "count" },
      missingThrough: { kind: "count", optional: true },
    },
  }),
  "encryption.ledger.fork": action({
    action: "encryption.ledger.fork",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      sequence: { kind: "count" },
      missingThrough: { kind: "count", optional: true },
    },
  }),
  // Critical (ADR 0168 §2). A copy of the ledger held an entry this installation did not write: which
  // copy, and the last entry that counts. Always `failed`; nothing was destroyed because of it.
  "encryption.ledger.altered": action({
    action: "encryption.ledger.altered",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      copy: { kind: "enum", values: ["primary", "database", "supplied"] },
      sequence: { kind: "count" },
    },
  }),
  // Critical (ADR 0081 §9). An operator accepted that part of the ledger is lost: the last entry known
  // before it, and the last one missing, when that is known.
  "encryption.ledger.gap-accepted": action({
    action: "encryption.ledger.gap-accepted",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      problem: { kind: "enum", values: ["missing", "behind", "forked", "altered"] },
      sequenceBefore: { kind: "count" },
      missingThrough: { kind: "count", optional: true },
      sequence: { kind: "count" },
      chainHead: { kind: "identifier" },
    },
  }),
  // Critical (ADR 0081 §10). A key that is recorded and should be usable is not: always `failed`,
  // with why as its reason. A boundary record: best effort and flood-bounded.
  "encryption.key.unavailable": action({
    action: "encryption.key.unavailable",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {},
  }),
  // Critical (ADR 0081 §2 and §10). Several stored values in one domain failed their integrity check
  // within a short time: how many, and in which domain, never which record.
  "encryption.integrity.failure": action({
    action: "encryption.integrity.failure",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "installation",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      domain: { kind: "identifier" },
      failures: { kind: "count" },
    },
  }),
} satisfies Record<string, SecurityAuditActionDefinition>);

/**
 * The actions only the database writes, from the capture triggers of `0012_security_audit_capture`
 * (ADR 0080 §5's table path). Core's writer never appends them: they describe changes no Core service
 * attributed. They are listed so their schemas are stated, checked by tests, and read by verification.
 * `auth.password.changed` and `auth.password.reset.request` are the triggers' too, but are listed with
 * the writer's, because the operator's terminal reset also writes them (ADR 0117 §7).
 */
export const TABLE_SECURITY_AUDIT_ACTIONS = Object.freeze({
  "auth.signin": action({
    action: "auth.signin",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "routine",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "auth.email.verified": action({
    action: "auth.email.verified",
    category: "authentication",
    actionVersion: 1,
    retentionClass: "routine",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "account.created": action({
    action: "account.created",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {
      how: {
        kind: "enum",
        values: ["setup", "invitation", "registration", "recovery", "bootstrap", "database"],
      },
    },
  }),
  "account.email.changed": action({
    action: "account.email.changed",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "account.email.unverified": action({
    action: "account.email.unverified",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  "account.signin-method.add": action({
    action: "account.signin-method.add",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    // The provider id only (for example `credential`): never the provider's account id or a token.
    metadata: { providerId: { kind: "identifier" } },
  }),
  "account.signin-method.remove": action({
    action: "account.signin-method.remove",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: { providerId: { kind: "identifier" } },
  }),
  "account.deleted": action({
    action: "account.deleted",
    category: "account",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "account",
    subjectAccount: "required",
    permission: "none",
    metadata: {},
  }),
  // Written once, by migration 0017, when it baselines security state that predates its records
  // (ADR 0086 §5): how much, and a digest of every key, which verification compares with the
  // baseline table. Never written when there is nothing to baseline.
  "audit.consistency.baseline": action({
    action: "audit.consistency.baseline",
    category: "audit",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: "audit",
    subjectAccount: "none",
    permission: "none",
    metadata: {
      devices: { kind: "count" },
      moduleDecisions: { kind: "count" },
      digest: { kind: "identifier" },
    },
  }),
  "database.change.unattributed": action({
    action: "database.change.unattributed",
    category: "platform",
    actionVersion: 1,
    retentionClass: "administrative",
    targetKind: null,
    subjectAccount: "none",
    permission: "none",
    // The table, the operation, and the row's key: never a column value (ADR 0080 §5).
    metadata: {
      table: {
        kind: "enum",
        values: [
          "ekklesia_core_grant",
          "ekklesia_core_platform_owner",
          "ekklesia_core_platform_owner_bootstrap",
          // Migration 0017 (ADR 0086 §4): added within version 1; no earlier value changes meaning.
          "ekklesia_core_device",
          "ekklesia_core_device_permission",
          "ekklesia_core_device_pairing_request",
          "ekklesia_core_module_state",
          "ekklesia_core_module_configuration",
          "ekklesia_core_module_inventory",
          // Migration 0018 (ADR 0087 §4): added within version 1, likewise.
          "ekklesia_core_role",
          "ekklesia_core_role_permission",
          "ekklesia_core_role_assignment",
          "ekklesia_core_permission_record",
          // Migration 0019 (ADR 0088 §6): added within version 1, likewise.
          "ekklesia_core_account_status",
        ],
      },
      operation: { kind: "enum", values: ["insert", "update", "delete", "truncate"] },
      key: { kind: "identifier", optional: true },
    },
  }),
} satisfies Record<string, SecurityAuditActionDefinition>);

export type CoreSecurityAuditAction = keyof typeof CORE_SECURITY_AUDIT_ACTIONS;

/** An action Core's writer appends. Table-only actions are not among them. */
export function securityAuditActionDefinition(
  name: string,
): SecurityAuditActionDefinition | undefined {
  return Object.hasOwn(CORE_SECURITY_AUDIT_ACTIONS, name)
    ? CORE_SECURITY_AUDIT_ACTIONS[name as CoreSecurityAuditAction]
    : undefined;
}

/** Every action Core records, by any path: the writer's and the capture triggers'. */
export function anySecurityAuditActionDefinition(
  name: string,
): SecurityAuditActionDefinition | undefined {
  return (
    securityAuditActionDefinition(name) ??
    (Object.hasOwn(TABLE_SECURITY_AUDIT_ACTIONS, name)
      ? TABLE_SECURITY_AUDIT_ACTIONS[name as keyof typeof TABLE_SECURITY_AUDIT_ACTIONS]
      : undefined)
  );
}
