import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { ekklesiaCoreUser } from "../identity/schema.js";

/**
 * Core-owned authorization schema: grants (explicit or relationship-derived), platform-owner
 * status, and an append-only audit log of every security-relevant mutation. Table and index names
 * are explicit and namespaced so ownership is unambiguous inside the shared public PostgreSQL
 * schema, exactly like `core/src/identity/schema.ts`. Foreign keys to `ekklesia_core_user` are
 * safe here (unlike a module referencing another module's tables) because Core owns both sides.
 */

export const ekklesiaCoreGrant = pgTable(
  "ekklesia_core_grant",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => ekklesiaCoreUser.id, { onDelete: "cascade" }),
    permissionId: text("permission_id").notNull(),
    scope: text("scope"),
    sourceKind: text("source_kind").notNull(),
    sourceRef: text("source_ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    createdByActorType: text("created_by_actor_type").notNull(),
    createdByActorId: text("created_by_actor_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByActorType: text("revoked_by_actor_type"),
    revokedByActorId: text("revoked_by_actor_id"),
  },
  (table) => [
    index("ekklesia_core_grant_user_permission_idx").on(table.userId, table.permissionId),
    // A module revokes its relationship grants by their source reference (ADR 0096 §4).
    index("ekklesia_core_grant_module_source_ref_idx")
      .on(table.sourceRef)
      .where(sql`${table.sourceKind} = 'relationship'`),
    check(
      "ekklesia_core_grant_source_kind_check",
      sql`${table.sourceKind} in ('explicit', 'relationship')`,
    ),
    // A relationship grant is created and revoked by its module (ADR 0096 §5).
    check(
      "ekklesia_core_grant_created_actor_type_check",
      sql`${table.createdByActorType} in ('user', 'system', 'module')`,
    ),
    check(
      "ekklesia_core_grant_revoked_actor_type_check",
      sql`${table.revokedByActorType} is null or ${table.revokedByActorType} in ('user', 'system', 'module')`,
    ),
  ],
);

export const ekklesiaCorePlatformOwner = pgTable(
  "ekklesia_core_platform_owner",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => ekklesiaCoreUser.id, { onDelete: "cascade" }),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
    grantedByActorType: text("granted_by_actor_type").notNull(),
    grantedByActorId: text("granted_by_actor_id"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByActorType: text("revoked_by_actor_type"),
    revokedByActorId: text("revoked_by_actor_id"),
  },
  (table) => [
    check(
      "ekklesia_core_platform_owner_granted_actor_type_check",
      sql`${table.grantedByActorType} in ('user', 'system')`,
    ),
    check(
      "ekklesia_core_platform_owner_revoked_actor_type_check",
      sql`${table.revokedByActorType} is null or ${table.revokedByActorType} in ('user', 'system')`,
    ),
  ],
);

/**
 * **Frozen** (ADR 0080 §12; migration `0011_security_audit`). Its rows were imported into the
 * security audit (`core/src/audit/`), marked imported, and Core no longer writes here: an
 * `ENABLE ALWAYS` trigger refuses every insert, update, delete, and truncate, and the table stays
 * readable. Removing it needs a later ADR. What follows describes the table as it was written.
 *
 * Append-only *by application convention*: Core's authorization store exposed no update or delete
 * path for these rows. That was a property of this codebase, not a database guarantee — no
 * PostgreSQL role, trigger, or rule prevented a database administrator, a future migration, or
 * anything else holding the same credentials from modifying them. `scope` intentionally rejects an
 * empty (but non-null) string — defense in depth matching the application-layer
 * `AuthorizationScope` contract, which never produces one — so a coding defect that slipped an
 * empty scope past that validation fails the whole grant-plus-audit transaction atomically instead
 * of recording a meaningless audit entry.
 *
 * `subject_user_id` is a **retained historical snapshot**, deliberately carrying no foreign key to
 * the live Better Auth user row. It previously cascaded on user deletion, which meant deleting a
 * user destroyed exactly the security history describing what that user had been granted and who
 * granted it — the audit trail disappeared precisely when it mattered most. The value stays a
 * plain, non-null identifier string; no name, email, or other profile data is ever copied here.
 */
export const ekklesiaCoreAuthorizationAudit = pgTable(
  "ekklesia_core_authorization_audit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    action: text("action").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    subjectUserId: text("subject_user_id").notNull(),
    permissionId: text("permission_id"),
    scope: text("scope"),
    grantId: uuid("grant_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("ekklesia_core_authorization_audit_subject_idx").on(table.subjectUserId),
    check(
      "ekklesia_core_authorization_audit_action_check",
      sql`${table.action} in ('grant.create', 'grant.revoke', 'platform_owner.grant', 'platform_owner.revoke')`,
    ),
    check(
      "ekklesia_core_authorization_audit_actor_type_check",
      sql`${table.actorType} in ('user', 'system')`,
    ),
    check(
      "ekklesia_core_authorization_audit_scope_check",
      sql`${table.scope} is null or length(${table.scope}) > 0`,
    ),
  ],
);

/**
 * The durable, single-row record meaning "platform-owner bootstrap was successfully consumed."
 *
 * Bootstrap's single-use authority previously came from the mere existence of a row in
 * `ekklesia_core_platform_owner` — which cascades on user deletion, so deleting the bootstrapped
 * owner's user row silently reopened the one-time operation that establishes the platform's first
 * administrator. This table exists specifically so that authority survives owner revocation and
 * user deletion: it has **no foreign key to any user**, and nothing in Core ever deletes from it.
 *
 * `id` is pinned by a check constraint to the single literal value `'singleton'`, so the primary
 * key makes a second row structurally impossible rather than merely unwritten by convention —
 * concurrent first attempts collide on the primary key inside their transactions.
 *
 * `consumed_for_user_id` is an optional historical snapshot of who bootstrap made an owner, in the
 * same retained-identifier style as the audit subject and carrying no profile data. It is null for
 * an installation whose consumed state was backfilled by migration, because a backfill cannot know
 * which of several historical owner rows the original single use actually targeted, and guessing
 * one would fabricate history.
 */
export const ekklesiaCorePlatformOwnerBootstrap = pgTable(
  "ekklesia_core_platform_owner_bootstrap",
  {
    id: text("id").primaryKey(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }).defaultNow().notNull(),
    consumedForUserId: text("consumed_for_user_id"),
  },
  (table) => [
    check("ekklesia_core_platform_owner_bootstrap_singleton_check", sql`${table.id} = 'singleton'`),
  ],
);

/** The only value `ekklesia_core_platform_owner_bootstrap.id` may ever hold. */
export const PLATFORM_OWNER_BOOTSTRAP_SINGLETON_ID = "singleton";

/**
 * Roles (ADR 0076 §3, ADR 0087 §1): a named, editable set of permissions, optionally bound to one
 * scope type. **Never deleted**: deleting a role archives it, and the runtime role holds no
 * `DELETE` on this table. The name and description are free text, so no audit record ever
 * carries them (ADR 0080 §4).
 */
export const ekklesiaCoreRole = pgTable(
  "ekklesia_core_role",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    scopeType: text("scope_type"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    createdByActorType: text("created_by_actor_type").notNull(),
    createdByActorId: text("created_by_actor_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedByActorType: text("archived_by_actor_type"),
    archivedByActorId: text("archived_by_actor_id"),
  },
  (table) => [
    check(
      "ekklesia_core_role_name_check",
      sql`length(${table.name}) between 1 and 80 and ${table.name} = btrim(${table.name})`,
    ),
    check("ekklesia_core_role_description_check", sql`length(${table.description}) <= 500`),
    check(
      "ekklesia_core_role_scope_type_check",
      sql`${table.scopeType} is null or length(${table.scopeType}) between 3 and 96`,
    ),
    check(
      "ekklesia_core_role_created_actor_type_check",
      sql`${table.createdByActorType} in ('user', 'system')`,
    ),
    check(
      "ekklesia_core_role_archived_check",
      sql`(${table.archivedAt} is null) = (${table.archivedByActorType} is null)
        and (${table.archivedByActorType} is null or ${table.archivedByActorType} in ('user', 'system'))`,
    ),
  ],
);

/** The permissions in a role, one row each. Removing a permission deletes its row; the audit keeps
 * the history (ADR 0087 §1). */
export const ekklesiaCoreRolePermission = pgTable(
  "ekklesia_core_role_permission",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => ekklesiaCoreRole.id, { onDelete: "restrict" }),
    permissionId: text("permission_id").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).defaultNow().notNull(),
    addedByActorType: text("added_by_actor_type").notNull(),
    addedByActorId: text("added_by_actor_id"),
  },
  (table) => [
    primaryKey({ columns: [table.roleId, table.permissionId] }),
    check(
      "ekklesia_core_role_permission_added_actor_type_check",
      sql`${table.addedByActorType} in ('user', 'system')`,
    ),
  ],
);

/**
 * One role given to one Account, optionally at one scope, optionally until an expiry (ADR 0076 §4).
 * Soft-revoked like a grant; equivalence is (Account, role, scope). Deleting the Account deletes its
 * live rows, as for grants (ADR 0087 §1).
 */
export const ekklesiaCoreRoleAssignment = pgTable(
  "ekklesia_core_role_assignment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => ekklesiaCoreUser.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => ekklesiaCoreRole.id, { onDelete: "restrict" }),
    scope: text("scope"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    createdByActorType: text("created_by_actor_type").notNull(),
    createdByActorId: text("created_by_actor_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByActorType: text("revoked_by_actor_type"),
    revokedByActorId: text("revoked_by_actor_id"),
  },
  (table) => [
    index("ekklesia_core_role_assignment_user_idx").on(table.userId),
    index("ekklesia_core_role_assignment_role_idx").on(table.roleId),
    check(
      "ekklesia_core_role_assignment_scope_check",
      sql`${table.scope} is null or length(${table.scope}) between 1 and 256`,
    ),
    check(
      "ekklesia_core_role_assignment_created_actor_type_check",
      sql`${table.createdByActorType} in ('user', 'system')`,
    ),
    check(
      "ekklesia_core_role_assignment_revoked_check",
      sql`(${table.revokedAt} is null) = (${table.revokedByActorType} is null)
        and (${table.revokedByActorType} is null or ${table.revokedByActorType} in ('user', 'system'))`,
    ),
  ],
);

/**
 * One row per permission Core has ever registered (ADR 0076 §11, ADR 0087 §1–§2): its owner, its
 * state, its last **approved** declaration, and a **pending** one awaiting review. Kept by the
 * startup comparison; **never deleted**, and the runtime role holds no `DELETE` on it. Nothing
 * reads it for an authorization decision yet (task 16).
 */
export const ekklesiaCorePermissionRecord = pgTable(
  "ekklesia_core_permission_record",
  {
    permissionId: text("permission_id").primaryKey(),
    /** The declaring module, or null for Core's own permissions. */
    moduleId: text("module_id"),
    state: text("state").notNull(),
    approvedBaseline: text("approved_baseline").notNull(),
    approvedScopes: text("approved_scopes").array().notNull(),
    approvedImplies: text("approved_implies").array().notNull(),
    approvedDescription: text("approved_description").notNull(),
    approvedModuleVersion: text("approved_module_version"),
    pendingBaseline: text("pending_baseline"),
    pendingScopes: text("pending_scopes").array(),
    pendingImplies: text("pending_implies").array(),
    pendingDescription: text("pending_description"),
    pendingModuleVersion: text("pending_module_version"),
    /** Whether the owning module may create relationship grants of it (ADR 0076 §4, ADR 0096 §7):
     * part of the approved declaration, so only a review approves it. False unless approved. */
    approvedRelationshipGrantable: boolean("approved_relationship_grantable")
      .notNull()
      .default(false),
    /** The pending declaration's flag, read only while a declaration is pending (`pending_baseline`
     * is set), and as false when null. An earlier release that does not know it leaves it as it was
     * when it clears or replaces a pending declaration, so it is never trusted on its own: Core
     * writes it with every pending declaration it writes (ADR 0096 §7). */
    pendingRelationshipGrantable: boolean("pending_relationship_grantable"),
    stateChangedAt: timestamp("state_changed_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("ekklesia_core_permission_record_module_idx").on(table.moduleId),
    check(
      "ekklesia_core_permission_record_state_check",
      sql`${table.state} in ('active', 'dormant', 'pending_review')`,
    ),
    check(
      "ekklesia_core_permission_record_approved_baseline_check",
      sql`${table.approvedBaseline} in ('public', 'authenticated', 'restricted')`,
    ),
    check(
      "ekklesia_core_permission_record_pending_check",
      sql`(${table.pendingBaseline} is null) = (${table.pendingScopes} is null)
        and (${table.pendingBaseline} is null) = (${table.pendingImplies} is null)
        and (${table.pendingBaseline} is null) = (${table.pendingDescription} is null)
        and (${table.pendingBaseline} is null or ${table.pendingBaseline} in ('public', 'authenticated', 'restricted'))
        and (${table.state} <> 'pending_review' or ${table.pendingBaseline} is not null)
        and (${table.state} <> 'dormant' or ${table.pendingBaseline} is null)`,
    ),
    check(
      "ekklesia_core_permission_record_owner_check",
      sql`(${table.moduleId} is null) = (${table.approvedModuleVersion} is null)`,
    ),
  ],
);

/**
 * The scope types the installed modules declare, enabled or not (ADR 0076 §2, ADR 0153 §4). The API
 * writes them when it starts, with the permission records, from the manifests it has read. The
 * database needs them because a module's relationship grant is checked and written by a database
 * function: nothing is given at a type that no installed module owns.
 */
export const ekklesiaCoreInstalledScopeType = pgTable(
  "ekklesia_core_installed_scope_type",
  {
    scopeType: text("scope_type").primaryKey(),
  },
  (table) => [
    check(
      "ekklesia_core_installed_scope_type_check",
      sql`length(${table.scopeType}) between 3 and 96`,
    ),
  ],
);

export const ekklesiaCoreGrantRelations = relations(ekklesiaCoreGrant, ({ one }) => ({
  user: one(ekklesiaCoreUser, {
    fields: [ekklesiaCoreGrant.userId],
    references: [ekklesiaCoreUser.id],
  }),
}));

export const ekklesiaCorePlatformOwnerRelations = relations(
  ekklesiaCorePlatformOwner,
  ({ one }) => ({
    user: one(ekklesiaCoreUser, {
      fields: [ekklesiaCorePlatformOwner.userId],
      references: [ekklesiaCoreUser.id],
    }),
  }),
);

// `ekklesiaCoreAuthorizationAudit` deliberately declares no `relations(...)` to the user table:
// its subject is a retained historical identifier that may name a user row that no longer exists,
// so modelling it as a live relation would misdescribe the data.

/** Explicit map passed to Drizzle, mirroring `identityAdapterSchema`'s explicit-mapping style. */
export const authorizationSchema = {
  authorizationAudit: ekklesiaCoreAuthorizationAudit,
  grant: ekklesiaCoreGrant,
  installedScopeType: ekklesiaCoreInstalledScopeType,
  platformOwner: ekklesiaCorePlatformOwner,
  platformOwnerBootstrap: ekklesiaCorePlatformOwnerBootstrap,
  permissionRecord: ekklesiaCorePermissionRecord,
  role: ekklesiaCoreRole,
  roleAssignment: ekklesiaCoreRoleAssignment,
  rolePermission: ekklesiaCoreRolePermission,
} as const;
