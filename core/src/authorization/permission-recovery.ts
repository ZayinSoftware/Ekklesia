import type { PermissionBaseline, PermissionId } from "@ekklesia/contracts";
import { appendSecurityAuditRecordWith, recordableScope } from "../audit/writer.js";
import { recordedModuleVersion } from "../modules/inventory.js";
import { yieldClosure } from "./delegation.js";
import {
  type ManagementRestoration,
  type ManagementSourceRow,
  managementRestorationMetadata,
  managementRestorationOf,
  managementSourcesSql,
  NO_MANAGEMENT_RESTORATION,
  restoredManagementScopeTypes,
  withPlannedRecords,
} from "./management-restoration.js";
import {
  permissionImpact,
  permissionImpactAsks,
  permissionImpactSources,
  permissionImpactSourcesSql,
} from "./permission-impact.js";
import {
  normalizedSet,
  type ObservedPermission,
  type PermissionDeclarationSnapshot,
  type PermissionReactivationPlan,
  type PermissionRecord,
  type PermissionRecordState,
  planPermissionReactivation,
  relationshipGrantableOf,
  sameDeclaration,
} from "./permission-records.js";
import type { AuthorizationPermissionRecordFact } from "./ports.js";

/**
 * The host operator's recovery of suspended permission records (ADR 0087 §8, ADR 0089; Stage 2 plan,
 * task 15a). A start with a different registry (a rollback to an older Core, an empty module mount)
 * makes permissions `dormant`, and they return only as `pending_review`. Once task 16's evaluator
 * reads the records, that suspends access, possibly to the very permission a review needs. This is
 * the way back that depends on nothing it repairs: no product Account, session, role, grant, or
 * permission, and not the platform-owner bypass, which task 27b retires.
 *
 * It runs on the host operator's **owner** connection only. The runtime role can write the record
 * table (the startup comparison runs as it), so the owner check is made here, inside the transaction,
 * before anything is written, as well as by the capture function, which describes a return to
 * `active` only by a `permission.reactivate` written in the owner role's own session (migration
 * 0020).
 *
 * One `READ COMMITTED` transaction, under the `SHARE ROW EXCLUSIVE` lock the startup comparison
 * takes, so the two never interleave: whichever comes second reads what the first committed. Every
 * record is updated first, then one `permission.reactivate` record per permission is appended, so the
 * audit chain is taken last. A failure anywhere changes nothing, and a repeat finds the permissions
 * already active and writes nothing.
 */

export type PermissionRecoveryErrorCode =
  | "PERMISSION_RECOVERY_NOT_OWNER"
  | "PERMISSION_RECOVERY_NOT_MIGRATED"
  | "PERMISSION_RECOVERY_BUSY"
  | "PERMISSION_RECOVERY_FAILED"
  /** Start fresh: not dormant or pending review, or not declared by the installed software.
   * Accept: not active with an expansion pending, or not declared. */
  | "PERMISSION_RECOVERY_NOT_ELIGIBLE"
  /** Start fresh: another permission's approved declaration implies it, so its holders would hold
   * it again (ADR 0093). */
  | "PERMISSION_RECOVERY_IMPLIED"
  /** Start fresh: reactivated, its baseline would not be `restricted`, so every signed-in Account
   * or everyone would hold it with no role or grant (ADR 0093). */
  | "PERMISSION_RECOVERY_BASELINE"
  /** Accept: the installed software now declares something other than what is pending. */
  | "PERMISSION_RECOVERY_STALE"
  /** Accept: the expansion would imply a permission that is suspended or not yet recorded
   * (ADR 0091 §5). */
  | "PERMISSION_RECOVERY_SUSPENDED_IMPLICATION";

const messages: Readonly<Record<PermissionRecoveryErrorCode, string>> = Object.freeze({
  PERMISSION_RECOVERY_BUSY:
    "The permission records are in use by another process, such as an API instance comparing them at startup. Nothing was changed; run the command again.",
  PERMISSION_RECOVERY_FAILED:
    "The permission records could not be read or changed; nothing was changed. Run pnpm doctor for the cause.",
  PERMISSION_RECOVERY_NOT_MIGRATED:
    "The database is not migrated far enough for this command, which needs core:0023_relationship_grants. Nothing was changed; run pnpm migrations:apply first.",
  PERMISSION_RECOVERY_NOT_ELIGIBLE:
    "A selected permission is not in a state this command changes, or the installed software does not declare it. Nothing was changed; see pnpm permissions:records.",
  PERMISSION_RECOVERY_IMPLIED:
    "Another permission's approved declaration implies a selected permission, so its holders would hold it again. Nothing was changed; the implying permission must stop implying it first.",
  PERMISSION_RECOVERY_BASELINE:
    "A selected permission would be active with a baseline other than restricted, so every signed-in Account (authenticated) or everyone (public) would hold it without any role or grant, and starting fresh cannot leave it without holders. Nothing was changed; reactivate it instead, or start it fresh once the installed software declares it restricted.",
  PERMISSION_RECOVERY_STALE:
    "The installed software declares something other than what is pending for a selected permission. Nothing was changed; start the API with this software so the pending declaration is refreshed, then review it again.",
  PERMISSION_RECOVERY_SUSPENDED_IMPLICATION:
    "A selected expansion would imply a permission that is dormant, pending review, or not yet recorded. Nothing was changed; recover or record that permission first.",
  PERMISSION_RECOVERY_NOT_OWNER:
    "This command changes permission records only as the database's owner role, the role that owns the permission-record table. Nothing was changed; connect with the migration credential (EKKLESIA_MIGRATION_DATABASE_URL).",
});

/** Never carries the underlying database error, SQL text, or stack. */
export class PermissionRecoveryError extends Error {
  readonly code: PermissionRecoveryErrorCode;
  /** The permission the refusal is about, when it is about one: an identifier, never anything else. */
  readonly permission?: string;

  constructor(code: PermissionRecoveryErrorCode, permission?: string) {
    super(messages[code]);
    this.name = "PermissionRecoveryError";
    this.code = code;
    if (permission !== undefined) {
      this.permission = permission;
    }
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** The one client a recovery runs on: a pg `Client` or a client checked out of a pool. */
export interface PermissionRecoveryClient {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: Row[]; readonly rowCount: number | null }>;
}

/**
 * Which permissions to consider. Each part is explicit: there is no "everything". A module or Core
 * selection takes its records that are not active, and its declared permissions with no record.
 */
export interface PermissionRecoverySelection {
  readonly permissionIds?: readonly string[];
  readonly moduleIds?: readonly string[];
  /** Core's own permissions (no owning module). */
  readonly core?: boolean;
}

export interface PermissionRecoveryInput {
  readonly selection: PermissionRecoverySelection;
  /** The current registry, composed from Core and the installed modules (`composeObservedPermissions`). */
  readonly observed: readonly ObservedPermission[];
  readonly correlationId?: string;
  /** Plans and checks everything, then rolls back. */
  readonly dryRun?: boolean;
  /** How long to wait for the record table's lock before giving up. Default 10 seconds. */
  readonly lockTimeoutMs?: number;
  /** The scope types the installed modules declare (ADR 0095 §3, review of #254): what the
   * reactivation newly makes acceptable to the management permissions, and the management it
   * restores. Empty by default, under which none is counted. */
  readonly declaredScopeTypes?: ReadonlySet<string>;
}

export interface PermissionRecoveryReport {
  /** In permission-id order. */
  readonly plans: readonly PermissionReactivationPlan[];
  /** How many records were returned to `active` (0 for a dry run). */
  readonly reactivated: number;
  /** The Core management authority the whole operation restores, apart from the permissions' own
   * holders, deduplicated across them (ADR 0095 §3). The same for a dry run. */
  readonly managementRestored: ManagementRestoration;
}

/** The record table, as one row of the owner's read. */
interface RecordRow {
  readonly permission_id: string;
  readonly module_id: string | null;
  readonly state: string;
  readonly approved_baseline: string;
  readonly approved_scopes: string[];
  readonly approved_implies: string[];
  readonly approved_description: string;
  readonly approved_module_version: string | null;
  readonly approved_relationship_grantable: boolean;
  readonly pending_baseline: string | null;
  readonly pending_scopes: string[] | null;
  readonly pending_implies: string[] | null;
  readonly pending_description: string | null;
  readonly pending_module_version: string | null;
  readonly pending_relationship_grantable: boolean | null;
}

function recordOf(row: RecordRow): PermissionRecord {
  return Object.freeze({
    approved: Object.freeze({
      baseline: row.approved_baseline as PermissionBaseline,
      description: row.approved_description,
      implies: normalizedSet(row.approved_implies),
      moduleVersion: row.approved_module_version,
      relationshipGrantable: row.approved_relationship_grantable === true,
      scopes: normalizedSet(row.approved_scopes),
    }),
    moduleId: row.module_id,
    pending:
      row.pending_baseline === null
        ? null
        : Object.freeze({
            baseline: row.pending_baseline as PermissionBaseline,
            description: row.pending_description ?? "",
            implies: normalizedSet(row.pending_implies ?? []),
            moduleVersion: row.pending_module_version,
            // Null on a pending declaration an earlier release wrote: false (ADR 0096 §7).
            relationshipGrantable: row.pending_relationship_grantable === true,
            scopes: normalizedSet(row.pending_scopes ?? []),
          }),
    permissionId: row.permission_id,
    state: row.state as PermissionRecordState,
  });
}

const readRecordsSql = `SELECT permission_id, module_id, state, approved_baseline, approved_scopes,
       approved_implies, approved_description, approved_module_version,
       approved_relationship_grantable, pending_baseline, pending_scopes, pending_implies,
       pending_description, pending_module_version, pending_relationship_grantable
  FROM ekklesia_core_permission_record ORDER BY permission_id`;

/** Which permission ids a selection names, in permission-id order. */
export function selectedPermissionIds(
  records: readonly PermissionRecord[],
  observed: readonly ObservedPermission[],
  selection: PermissionRecoverySelection,
): readonly string[] {
  const ids = new Set(selection.permissionIds ?? []);
  const modules = new Set(selection.moduleIds ?? []);
  const owned = (moduleId: string | null): boolean =>
    moduleId === null ? selection.core === true : modules.has(moduleId);
  const recorded = new Set(records.map((row) => row.permissionId));
  for (const row of records) {
    if (row.state !== "active" && owned(row.moduleId)) {
      ids.add(row.permissionId);
    }
  }
  for (const permission of observed) {
    if (!recorded.has(permission.permissionId) && owned(permission.moduleId)) {
      ids.add(permission.permissionId);
    }
  }
  return Object.freeze([...ids].sort());
}

/** Every plan for the selection, against the records and the registry. Pure. */
export function planPermissionRecovery(
  records: readonly PermissionRecord[],
  observed: readonly ObservedPermission[],
  selection: PermissionRecoverySelection,
): readonly PermissionReactivationPlan[] {
  const byId = new Map(records.map((row) => [row.permissionId, row]));
  const declared = new Map(observed.map((permission) => [permission.permissionId, permission]));
  return Object.freeze(
    selectedPermissionIds(records, observed, selection).map((permissionId) =>
      planPermissionReactivation(permissionId, byId.get(permissionId), declared.get(permissionId)),
    ),
  );
}

async function readRecords(client: PermissionRecoveryClient): Promise<readonly PermissionRecord[]> {
  try {
    return (await client.query<RecordRow>(readRecordsSql)).rows.map(recordOf);
  } catch {
    throw new PermissionRecoveryError("PERMISSION_RECOVERY_FAILED");
  }
}

/**
 * One module's permissions that authorize now, in id order: what the installer keeps right before it
 * removes the module, and gives back with it and nothing more (ADR 0143 §8). Read-only.
 */
export async function readActivePermissions(
  client: PermissionRecoveryClient,
  moduleId: string,
): Promise<readonly string[]> {
  return (await readRecords(client))
    .filter((row) => row.moduleId === moduleId && row.state === "active")
    .map((row) => row.permissionId)
    .sort();
}

/**
 * Every record that is not plainly active, as the operator's listing shows it: what recovery would
 * do with each against the current registry. Read-only; no lock is taken and nothing is written.
 */
export async function describePermissionRecords(
  client: PermissionRecoveryClient,
  observed: readonly ObservedPermission[],
): Promise<readonly PermissionReactivationPlan[]> {
  const records = await readRecords(client);
  const ids = records
    .filter((row) => row.state !== "active" || row.pending !== null)
    .map((row) => row.permissionId);
  const declared = new Map(observed.map((permission) => [permission.permissionId, permission]));
  const recorded = new Map(records.map((row) => [row.permissionId, row]));
  return Object.freeze(
    ids.map((permissionId) =>
      planPermissionReactivation(
        permissionId,
        recorded.get(permissionId),
        declared.get(permissionId),
      ),
    ),
  );
}

/** Whether the connected session logged in as the role owning the record table (migration 0020's
 * own test: `session_user`, which neither `SET ROLE` nor a definer function changes). */
const ownerSessionSql = `SELECT to_regclass('public.ekklesia_core_permission_record') IS NOT NULL
       AND (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = session_user)
         IS NOT DISTINCT FROM
         (SELECT c.relowner FROM pg_catalog.pg_class AS c
           WHERE c.oid = to_regclass('public.ekklesia_core_permission_record')) AS owner`;

/** Whether migration 0020, which teaches the capture function `permission.reactivate`, is applied.
 * Without it every return to active would be recorded as unattributed. */
const migratedSql = `SELECT EXISTS (SELECT 1 FROM ekklesia_core_migrations
                WHERE module_id = 'core' AND migration_tag = $1) AS migrated`;

const updateSql = `UPDATE ekklesia_core_permission_record
   SET state = 'active',
       approved_baseline = $2, approved_scopes = $3, approved_implies = $4,
       approved_description = $5, approved_module_version = $6,
       pending_baseline = $7, pending_scopes = $8, pending_implies = $9,
       pending_description = $10, pending_module_version = $11,
       approved_relationship_grantable = $12, pending_relationship_grantable = $13,
       state_changed_at = now(), updated_at = now()
 WHERE permission_id = $1 AND state IN ('dormant', 'pending_review')`;

/** The holders the reactivation lets authorize again once task 16 reads the records: the roles
 * listing the permission, and the live grants and role assignments that hold it. Counts only. */
const holdersSql = `SELECT
  (SELECT count(*) FROM ekklesia_core_role_permission AS rp WHERE rp.permission_id = $1)::int AS roles,
  (SELECT count(*) FROM ekklesia_core_grant AS g
    WHERE g.permission_id = $1 AND g.revoked_at IS NULL
      AND (g.expires_at IS NULL OR g.expires_at > now()))::int AS grants,
  (SELECT count(*) FROM ekklesia_core_role_assignment AS a
    WHERE a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())
      AND a.role_id IN (SELECT rp.role_id FROM ekklesia_core_role_permission AS rp
                         WHERE rp.permission_id = $1))::int AS assignments`;

function prefixed(prefix: string, version: string | null): Record<string, string> {
  if (version === null) {
    return {};
  }
  const recorded = recordedModuleVersion(version);
  return Object.fromEntries(
    Object.entries(recorded).map(([key, value]) => [
      `${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}`,
      value,
    ]),
  );
}

function pendingColumns(pending: PermissionDeclarationSnapshot | null, moduleId: string | null) {
  return pending === null
    ? [null, null, null, null, null]
    : [
        pending.baseline,
        [...pending.scopes],
        [...pending.implies],
        pending.description,
        moduleId === null ? null : pending.moduleVersion,
      ];
}

const busyCodes = new Set(["55P03", "40P01", "40001"]);

function errorCode(error: unknown): string | undefined {
  const code = (error as { readonly code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * The operator's one transaction (ADR 0089 §5): the owner check and the migration check, the
 * startup comparison's own lock, then one read of the records, given to `work`. `work` returns
 * whether to commit. A failure anywhere rolls everything back, and is a sanitized error.
 */
async function inOwnerTransaction<Result>(
  client: PermissionRecoveryClient,
  options: { readonly lockTimeoutMs?: number; readonly migration: string },
  work: (
    records: readonly PermissionRecord[],
  ) => Promise<{ readonly commit: boolean; readonly result: Result }>,
): Promise<Result> {
  const lockTimeoutMs = options.lockTimeoutMs ?? 10_000;
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs <= 0) {
    throw new PermissionRecoveryError("PERMISSION_RECOVERY_FAILED");
  }
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  } catch {
    throw new PermissionRecoveryError("PERMISSION_RECOVERY_FAILED");
  }
  try {
    const [session] = (await client.query<{ owner: boolean }>(ownerSessionSql)).rows;
    if (session?.owner !== true) {
      throw new PermissionRecoveryError("PERMISSION_RECOVERY_NOT_OWNER");
    }
    const [migration] = (
      await client.query<{ migrated: boolean }>(migratedSql, [options.migration])
    ).rows;
    if (migration?.migrated !== true) {
      throw new PermissionRecoveryError("PERMISSION_RECOVERY_NOT_MIGRATED");
    }
    await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`);
    // The startup comparison's own lock (ADR 0087 §3): the two serialize, and each reads what the
    // other committed.
    await client.query("LOCK TABLE ekklesia_core_permission_record IN SHARE ROW EXCLUSIVE MODE");
    const records = (await client.query<RecordRow>(readRecordsSql)).rows.map(recordOf);
    const { commit, result } = await work(records);
    await client.query(commit ? "COMMIT" : "ROLLBACK");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof PermissionRecoveryError) {
      throw error;
    }
    throw new PermissionRecoveryError(
      busyCodes.has(errorCode(error) ?? "")
        ? "PERMISSION_RECOVERY_BUSY"
        : "PERMISSION_RECOVERY_FAILED",
    );
  }
}

type Reactivation = Extract<PermissionReactivationPlan, { kind: "reactivate" }>;

/** One reactivation's update (ADR 0089 §3). */
async function reactivate(client: PermissionRecoveryClient, plan: Reactivation): Promise<void> {
  const { approved, pending, moduleId } = plan.after;
  const updated = await client.query(updateSql, [
    plan.permissionId,
    approved.baseline,
    [...approved.scopes],
    [...approved.implies],
    approved.description,
    moduleId === null ? null : approved.moduleVersion,
    ...pendingColumns(pending, moduleId),
    relationshipGrantableOf(approved),
    pending === null ? null : relationshipGrantableOf(pending),
  ]);
  if (updated.rowCount !== 1) {
    throw new PermissionRecoveryError("PERMISSION_RECOVERY_FAILED");
  }
}

/** One reactivation's `permission.reactivate` record (ADR 0089 §6). */
async function recordReactivation(
  client: PermissionRecoveryClient,
  plan: Reactivation,
  correlationId: string | undefined,
): Promise<void> {
  const [holders] = (
    await client.query<{ roles: number; grants: number; assignments: number }>(holdersSql, [
      plan.permissionId,
    ])
  ).rows;
  await appendSecurityAuditRecordWith(client, {
    action: "permission.reactivate",
    actor: { kind: "operator" },
    authority: "operator",
    ...(correlationId === undefined ? {} : { correlationId }),
    metadata: {
      ...(plan.after.moduleId === null ? {} : { moduleId: plan.after.moduleId }),
      approvedBaseline: plan.facts.approvedBaseline,
      currentBaseline: plan.facts.currentBaseline,
      descriptionChanged: plan.facts.descriptionChanged,
      fromState: plan.facts.fromState,
      impliesDropped: plan.facts.impliesDropped,
      impliesPending: plan.facts.impliesPending,
      // Not the relationship-grant flag: the record is at the store's 16 keys with both module
      // versions. A reactivation only ever keeps or drops it (ADR 0096 §7); its preview shows which.
      scopesDropped: plan.facts.scopesDropped,
      scopesPending: plan.facts.scopesPending,
      ...prefixed("approved", plan.before.approved.moduleVersion),
      ...prefixed("current", plan.current.moduleVersion),
      assignments: holders?.assignments ?? 0,
      grants: holders?.grants ?? 0,
      roles: holders?.roles ?? 0,
    },
    permissionId: plan.permissionId,
    targetId: plan.permissionId,
  });
}

/**
 * What an operation restores of Core's management (ADR 0095 §3): the scope types its planned records
 * newly make acceptable, and the live sources there, read in the operation's own transaction, under
 * the record table's lock. `installed` is the installed modules' scope types.
 */
async function restorationOf(
  client: PermissionRecoveryClient,
  records: readonly PermissionRecord[],
  planned: readonly PermissionRecord[],
  installed: ReadonlySet<string> | undefined,
): Promise<ManagementRestoration> {
  const types = restoredManagementScopeTypes(
    records,
    withPlannedRecords(records, planned),
    installed ?? new Set<string>(),
  );
  if (types.length === 0) return NO_MANAGEMENT_RESTORATION;
  const rows = (await client.query(managementSourcesSql, [JSON.stringify(types)]))
    .rows as unknown as ManagementSourceRow[];
  return managementRestorationOf(types, rows);
}

/** The operation's one `permission.management.restored` record, when it restores any. */
async function recordRestoration(
  client: PermissionRecoveryClient,
  restoration: ManagementRestoration,
  operation: "reactivate" | "start-fresh" | "accept-expansion",
  correlationId: string | undefined,
): Promise<void> {
  if (restoration.scopeTypes === 0) return;
  await appendSecurityAuditRecordWith(client, {
    action: "permission.management.restored",
    actor: { kind: "operator" },
    authority: "operator",
    ...(correlationId === undefined ? {} : { correlationId }),
    metadata: { operation, ...managementRestorationMetadata(restoration) },
  });
}

/**
 * Returns the selected eligible permissions to `active` (ADR 0087 §8), each with its one
 * `permission.reactivate` record, in one transaction. Never creates a grant, assigns or edits a
 * role, approves an expansion, or touches a record outside the selection.
 */
export async function reactivatePermissionRecords(
  client: PermissionRecoveryClient,
  input: PermissionRecoveryInput,
): Promise<PermissionRecoveryReport> {
  return inOwnerTransaction(
    client,
    {
      migration: "0023_relationship_grants",
      ...(input.lockTimeoutMs === undefined ? {} : { lockTimeoutMs: input.lockTimeoutMs }),
    },
    async (records) => {
      const plans = planPermissionRecovery(records, input.observed, input.selection);
      const reactivations = plans.filter(
        (plan): plan is Reactivation => plan.kind === "reactivate",
      );
      const managementRestored = await restorationOf(
        client,
        records,
        reactivations.map((plan) => plan.after),
        input.declaredScopeTypes,
      );
      if (input.dryRun === true || reactivations.length === 0) {
        return {
          commit: false,
          result: Object.freeze({ managementRestored, plans, reactivated: 0 }),
        };
      }
      // Every record first, then every record of the audit (ADR 0089 §5).
      for (const plan of reactivations) {
        await reactivate(client, plan);
      }
      for (const plan of reactivations) {
        await recordReactivation(client, plan, input.correlationId);
      }
      await recordRestoration(client, managementRestored, "reactivate", input.correlationId);
      return {
        commit: true,
        result: Object.freeze({ managementRestored, plans, reactivated: reactivations.length }),
      };
    },
  );
}

/** Start fresh and accept an expansion (ADR 0076 §11, ADR 0093; task 17c). */
export interface PermissionChangeInput {
  /** Each permission named; there is no module, Core, or "everything" selection. */
  readonly permissionIds: readonly string[];
  /** The current registry, composed from Core and the installed modules (`composeObservedPermissions`). */
  readonly observed: readonly ObservedPermission[];
  readonly correlationId?: string;
  /** Plans and checks everything, then rolls back. */
  readonly dryRun?: boolean;
  readonly lockTimeoutMs?: number;
  /** The scope types the installed modules declare (ADR 0095 §3, ADR 0076 §2), for an accepted
   * expansion's Accounts count, as the evaluator decides them: the management permissions' types,
   * and the owners every permission's types need. Empty by default; absent, owners are not checked. */
  readonly declaredScopeTypes?: ReadonlySet<string>;
}

export interface StartFreshPlan {
  readonly permissionId: string;
  readonly moduleId: string | null;
  readonly fromState: "dormant" | "pending_review";
  /** Roles listing it, which lose it. */
  readonly roles: number;
  /** Unrevoked explicit grants of it, which are revoked. */
  readonly grants: number;
  /** Unrevoked relationship grants of it, which are revoked. */
  readonly relationshipGrants: number;
  /** Live assignments of those roles, which keep the role but no longer this permission. */
  readonly assignments: number;
}

export interface AcceptExpansionPlan {
  readonly permissionId: string;
  readonly moduleId: string | null;
  readonly approvedBaseline: PermissionBaseline;
  readonly acceptedBaseline: PermissionBaseline;
  readonly scopesAdded: number;
  readonly impliesAdded: number;
  /** Whether accepting lets its module create relationship grants of it, which the approved
   * declaration does not (ADR 0096 §7): shown before it is accepted, and recorded. */
  readonly relationshipGrantsAdded: boolean;
  readonly descriptionChanged: boolean;
  /** The live references naming it: the roles listing it, and its live grants and assignments. */
  readonly roles: number;
  readonly grants: number;
  readonly assignments: number;
  /** Distinct Accounts that hold it under the accepted declaration, directly or through a
   * permission that implies it (ADR 0093, `./permission-impact.ts`). */
  readonly accounts: number;
}

export interface PermissionChangeReport<Plan> {
  readonly plans: readonly Plan[];
  /** How many permissions were changed (0 for a dry run). */
  readonly changed: number;
  /** The Core management authority the whole operation restores, apart from the permissions' own
   * holders, deduplicated across them (ADR 0095 §3). The same for a dry run. */
  readonly managementRestored: ManagementRestoration;
}

function selectedOnce(permissionIds: readonly string[]): readonly string[] {
  const ids = [...new Set(permissionIds)].sort();
  if (ids.length === 0) {
    throw new PermissionRecoveryError("PERMISSION_RECOVERY_NOT_ELIGIBLE");
  }
  return ids;
}

const purgeCountsSql = `SELECT
  (SELECT count(*) FROM ekklesia_core_role_permission AS rp WHERE rp.permission_id = $1)::int AS roles,
  (SELECT count(*) FROM ekklesia_core_grant AS g
    WHERE g.permission_id = $1 AND g.revoked_at IS NULL AND g.source_kind = 'explicit')::int AS grants,
  (SELECT count(*) FROM ekklesia_core_grant AS g
    WHERE g.permission_id = $1 AND g.revoked_at IS NULL AND g.source_kind <> 'explicit')::int
    AS relationship_grants,
  (SELECT count(*) FROM ekklesia_core_role_assignment AS a
    WHERE a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())
      AND a.role_id IN (SELECT rp.role_id FROM ekklesia_core_role_permission AS rp
                         WHERE rp.permission_id = $1))::int AS assignments`;

/**
 * "Start fresh" (ADR 0076 §11, ADR 0093): removes each selected suspended permission from every role
 * and revokes every unrevoked grant of it, then reactivates it as `reactivatePermissionRecords`
 * would, with no holders. All or nothing, for the whole selection:
 *
 * - each must be `dormant` or `pending_review` and declared by the installed software, so the
 *   reactivation happens (never a purge that leaves it suspended);
 * - the declaration the reactivation approves must be `restricted`: a looser baseline holds it for
 *   every signed-in Account or everyone, with no role or grant to remove;
 * - none may be implied by another permission's **approved** declaration, active or suspended:
 *   that permission's holders would hold it again, now or at that permission's recovery.
 *
 * Each removal is a `role.update` (`permission-removed`) and each revocation a `grant.revoke`, by the
 * `operator`, so the capture function describes them as it describes the stores'. Then
 * `permission.reactivate`, and one `permission.dormant.purge` with the counts. Under the record
 * table's lock only: it takes no role row lock and no grant or assignment tuple lock, so it cannot
 * deadlock with the stores, which take those before the table (ADR 0091 §5). Assignments are kept.
 */
export async function startFreshPermissionRecords(
  client: PermissionRecoveryClient,
  input: PermissionChangeInput,
): Promise<PermissionChangeReport<StartFreshPlan>> {
  const selected = selectedOnce(input.permissionIds);
  return inOwnerTransaction(
    client,
    {
      migration: "0023_relationship_grants",
      ...(input.lockTimeoutMs === undefined ? {} : { lockTimeoutMs: input.lockTimeoutMs }),
    },
    async (records) => {
      const byId = new Map(records.map((row) => [row.permissionId, row]));
      const declared = new Map(input.observed.map((entry) => [entry.permissionId, entry]));
      const reactivations: Reactivation[] = [];
      const plans: StartFreshPlan[] = [];
      for (const permissionId of selected) {
        const recorded = byId.get(permissionId);
        const plan = planPermissionReactivation(permissionId, recorded, declared.get(permissionId));
        if (plan.kind !== "reactivate" || recorded === undefined) {
          throw new PermissionRecoveryError("PERMISSION_RECOVERY_NOT_ELIGIBLE", permissionId);
        }
        // Held by its baseline, it would not be left without holders: the declaration reactivation
        // approves must be restricted (what the installed software declares can narrow it to that).
        if (plan.after.approved.baseline !== "restricted") {
          throw new PermissionRecoveryError("PERMISSION_RECOVERY_BASELINE", permissionId);
        }
        const implier = records.find(
          (row) =>
            row.permissionId !== permissionId &&
            row.moduleId === recorded.moduleId &&
            row.approved.implies.includes(permissionId),
        );
        if (implier !== undefined) {
          throw new PermissionRecoveryError("PERMISSION_RECOVERY_IMPLIED", permissionId);
        }
        const [counts] = (
          await client.query<{
            roles: number;
            grants: number;
            relationship_grants: number;
            assignments: number;
          }>(purgeCountsSql, [permissionId])
        ).rows;
        reactivations.push(plan);
        plans.push(
          Object.freeze({
            assignments: counts?.assignments ?? 0,
            fromState: recorded.state as "dormant" | "pending_review",
            grants: counts?.grants ?? 0,
            moduleId: recorded.moduleId,
            permissionId,
            relationshipGrants: counts?.relationship_grants ?? 0,
            roles: counts?.roles ?? 0,
          }),
        );
      }
      // Starting fresh discards the permission's own holders, not Core's management at its module's
      // scope types: approving those types restores it (ADR 0095 §3).
      const managementRestored = await restorationOf(
        client,
        records,
        reactivations.map((plan) => plan.after),
        input.declaredScopeTypes,
      );
      if (input.dryRun === true) {
        return {
          commit: false,
          result: Object.freeze({ changed: 0, managementRestored, plans: Object.freeze(plans) }),
        };
      }
      const operator = {
        actor: { kind: "operator" as const },
        authority: "operator" as const,
        ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
      };
      for (const [index, plan] of plans.entries()) {
        const removed = (
          await client.query<{ role_id: string }>(
            "DELETE FROM ekklesia_core_role_permission WHERE permission_id = $1 RETURNING role_id::text",
            [plan.permissionId],
          )
        ).rows;
        const revoked = (
          await client.query<{
            id: string;
            user_id: string;
            scope: string | null;
            source_kind: string;
          }>(
            `UPDATE ekklesia_core_grant
                SET revoked_at = now(), revoked_by_actor_type = 'system', revoked_by_actor_id = NULL
              WHERE permission_id = $1 AND revoked_at IS NULL
          RETURNING id::text, user_id, scope, source_kind`,
            [plan.permissionId],
          )
        ).rows;
        await reactivate(client, reactivations[index] as Reactivation);
        for (const row of [...removed].sort((a, b) => a.role_id.localeCompare(b.role_id))) {
          await appendSecurityAuditRecordWith(client, {
            ...operator,
            action: "role.update",
            metadata: { change: "permission-removed" },
            permissionId: plan.permissionId,
            targetId: row.role_id,
          });
        }
        for (const row of [...revoked].sort((a, b) => a.id.localeCompare(b.id))) {
          await appendSecurityAuditRecordWith(client, {
            ...operator,
            action: "grant.revoke",
            permissionId: plan.permissionId,
            scope: recordableScope(row.scope),
            subjectAccountId: row.user_id,
            targetId: row.id,
          });
        }
        await recordReactivation(client, reactivations[index] as Reactivation, input.correlationId);
        await appendSecurityAuditRecordWith(client, {
          ...operator,
          action: "permission.dormant.purge",
          metadata: {
            ...(plan.moduleId === null ? {} : { moduleId: plan.moduleId }),
            assignmentsAffected: plan.assignments,
            fromState: plan.fromState,
            // What this transaction revoked, not the plan's count: a store's revocation that
            // committed first is that store's.
            grantsRevoked: revoked.filter((row) => row.source_kind === "explicit").length,
            relationshipGrantsRevoked: revoked.filter((row) => row.source_kind !== "explicit")
              .length,
            rolesRemoved: removed.length,
          },
          permissionId: plan.permissionId,
          targetId: plan.permissionId,
        });
      }
      // Only the started permission's own roles and grants were removed above, never a management
      // permission's, so what the plan restores is what the commit restores.
      await recordRestoration(client, managementRestored, "start-fresh", input.correlationId);
      return {
        commit: true,
        result: Object.freeze({
          changed: plans.length,
          managementRestored,
          plans: Object.freeze(plans),
        }),
      };
    },
  );
}

function added(next: readonly string[], approved: readonly string[]): readonly string[] {
  const present = new Set(approved);
  return next.filter((value) => !present.has(value));
}

/**
 * "Accept an expansion" (ADR 0076 §11, ADR 0093): approves the pending declaration of each selected
 * active permission, exactly as recorded, by the host operator. All or nothing:
 *
 * - each must be `active` with an expansion pending, and the installed software must still declare
 *   exactly the pending meaning (baseline, scope types, `implies`); otherwise it is stale;
 * - nothing it newly implies, through the closure, may be suspended or unrecorded: accepting would
 *   give every holder a claim that takes effect at that permission's recovery, unreviewed
 *   (ADR 0091 §5).
 *
 * The approved declaration becomes the pending one, column for column, and the pending one is
 * cleared, with one `permission.declaration.accept`, which migration 0022's capture function
 * describes only in the owner role's own session.
 */
export async function acceptPermissionExpansions(
  client: PermissionRecoveryClient,
  input: PermissionChangeInput,
): Promise<PermissionChangeReport<AcceptExpansionPlan>> {
  const selected = selectedOnce(input.permissionIds);
  return inOwnerTransaction(
    client,
    {
      migration: "0023_relationship_grants",
      ...(input.lockTimeoutMs === undefined ? {} : { lockTimeoutMs: input.lockTimeoutMs }),
    },
    async (records) => {
      const byId = new Map(records.map((row) => [row.permissionId, row]));
      const declared = new Map(input.observed.map((entry) => [entry.permissionId, entry]));
      const facts = records.map(
        (row) =>
          ({
            approvedBaseline: row.approved.baseline,
            approvedImplies: [...row.approved.implies],
            approvedScopes: [...row.approved.scopes],
            moduleId: row.moduleId,
            permissionId: row.permissionId as PermissionId,
            state: row.state,
          }) satisfies AuthorizationPermissionRecordFact,
      );
      const plans: AcceptExpansionPlan[] = [];
      for (const permissionId of selected) {
        const recorded = byId.get(permissionId);
        const current = declared.get(permissionId);
        if (
          recorded === undefined ||
          recorded.state !== "active" ||
          recorded.pending === null ||
          current === undefined ||
          current.moduleId !== recorded.moduleId
        ) {
          throw new PermissionRecoveryError("PERMISSION_RECOVERY_NOT_ELIGIBLE", permissionId);
        }
        const pending = recorded.pending;
        if (!sameDeclaration(current.declaration, pending)) {
          throw new PermissionRecoveryError("PERMISSION_RECOVERY_STALE", permissionId);
        }
        const newlyImplied = added(pending.implies, recorded.approved.implies);
        const suspended = yieldClosure(newlyImplied as PermissionId[], facts).find(
          (implied) => byId.get(implied)?.state !== "active",
        );
        if (suspended !== undefined) {
          throw new PermissionRecoveryError(
            "PERMISSION_RECOVERY_SUSPENDED_IMPLICATION",
            permissionId,
          );
        }
        const [holders] = (
          await client.query<{ roles: number; grants: number; assignments: number }>(holdersSql, [
            permissionId,
          ])
        ).rows;
        const sources = permissionImpactSources(
          (
            await client.query(permissionImpactSourcesSql, [
              JSON.stringify(permissionImpactAsks(recorded, records)),
            ])
          ).rows,
        );
        const { impact } = permissionImpact(
          recorded,
          pending,
          records,
          sources,
          input.declaredScopeTypes,
          input.declaredScopeTypes,
        );
        plans.push(
          Object.freeze({
            acceptedBaseline: pending.baseline,
            accounts: impact.accounts,
            approvedBaseline: recorded.approved.baseline,
            assignments: holders?.assignments ?? 0,
            descriptionChanged: pending.description !== recorded.approved.description,
            grants: holders?.grants ?? 0,
            impliesAdded: newlyImplied.length,
            moduleId: recorded.moduleId,
            permissionId,
            relationshipGrantsAdded:
              relationshipGrantableOf(pending) && !relationshipGrantableOf(recorded.approved),
            roles: holders?.roles ?? 0,
            scopesAdded: added(pending.scopes, recorded.approved.scopes).length,
          }),
        );
      }
      // Accepting approves exactly what was pending: a scope type it newly approves restores Core's
      // management there (ADR 0095 §3).
      const managementRestored = await restorationOf(
        client,
        records,
        plans.map((plan) => {
          const recorded = byId.get(plan.permissionId) as PermissionRecord;
          return Object.freeze({
            ...recorded,
            approved: recorded.pending ?? recorded.approved,
            pending: null,
          });
        }),
        input.declaredScopeTypes,
      );
      if (input.dryRun === true) {
        return {
          commit: false,
          result: Object.freeze({ changed: 0, managementRestored, plans: Object.freeze(plans) }),
        };
      }
      for (const plan of plans) {
        // Column for column, so the approved declaration is exactly what was pending.
        const updated = await client.query(
          `UPDATE ekklesia_core_permission_record
              SET approved_baseline = pending_baseline, approved_scopes = pending_scopes,
                  approved_implies = pending_implies, approved_description = pending_description,
                  approved_module_version = pending_module_version,
                  approved_relationship_grantable = coalesce(pending_relationship_grantable, false),
                  pending_baseline = NULL, pending_scopes = NULL, pending_implies = NULL,
                  pending_description = NULL, pending_module_version = NULL,
                  pending_relationship_grantable = NULL, updated_at = now()
            WHERE permission_id = $1 AND state = 'active' AND pending_baseline IS NOT NULL`,
          [plan.permissionId],
        );
        if (updated.rowCount !== 1) {
          throw new PermissionRecoveryError("PERMISSION_RECOVERY_FAILED");
        }
      }
      for (const plan of plans) {
        const before = byId.get(plan.permissionId) as PermissionRecord;
        await appendSecurityAuditRecordWith(client, {
          action: "permission.declaration.accept",
          actor: { kind: "operator" },
          authority: "operator",
          ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
          metadata: {
            ...(plan.moduleId === null ? {} : { moduleId: plan.moduleId }),
            acceptedBaseline: plan.acceptedBaseline,
            accounts: plan.accounts,
            approvedBaseline: plan.approvedBaseline,
            assignments: plan.assignments,
            descriptionChanged: plan.descriptionChanged,
            grants: plan.grants,
            impliesAdded: plan.impliesAdded,
            relationshipGrantsAdded: plan.relationshipGrantsAdded,
            roles: plan.roles,
            scopesAdded: plan.scopesAdded,
            ...prefixed("approved", before.approved.moduleVersion),
            ...prefixed("accepted", before.pending?.moduleVersion ?? null),
          },
          permissionId: plan.permissionId,
          targetId: plan.permissionId,
        });
      }
      await recordRestoration(client, managementRestored, "accept-expansion", input.correlationId);
      return {
        commit: true,
        result: Object.freeze({
          changed: plans.length,
          managementRestored,
          plans: Object.freeze(plans),
        }),
      };
    },
  );
}
