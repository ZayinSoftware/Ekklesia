import { type ModuleId, moduleTablePrefix } from "@ekklesia/contracts";
import { overlappingModules, owningModulePrefix } from "../database/module-roles.js";
import type {
  DiscoveredModuleMigration,
  ModuleMigrationAggregate,
} from "../modules/migration-discovery.js";
import { CORE_MIGRATION_SOURCE_ID, NEWEST_CORE_MIGRATION_TAG } from "./core-source.js";

const DEFAULT_MIGRATION_LOCK_TIMEOUT_MS = 10_000;

export type MigrationRunnerErrorCode =
  | "MIGRATION_APPROVAL_LOOKUP_FAILED"
  | "MIGRATION_APPROVAL_REQUIRED"
  | "MIGRATION_AUDIT_FAILED"
  | "MIGRATION_CHECKSUM_MISMATCH"
  | "MIGRATION_CLEANUP_FAILED"
  | "MIGRATION_CONFIGURATION_INVALID"
  | "MIGRATION_CONNECTION_FAILED"
  | "MIGRATION_CORE_OBJECTS_CHANGED"
  | "MIGRATION_EXECUTION_FAILED"
  | "MIGRATION_HISTORY_INVALID"
  | "MIGRATION_HISTORY_READ_FAILED"
  | "MIGRATION_LOCK_FAILED"
  | "MIGRATION_LOCK_TIMEOUT"
  | "MIGRATION_MODULE_IDS_OVERLAP"
  | "MIGRATION_MODULE_ROLES_MISSING"
  | "MIGRATION_OBJECTS_NOT_ALLOWED"
  | "MIGRATION_PLAN_CHANGED"
  | "MIGRATION_PRIVILEGES_FAILED"
  | "MIGRATION_PROTECTIONS_FAILED"
  | "MIGRATION_ROLE_INVALID"
  | "MIGRATION_SAFETY_CHECK_FAILED"
  | "MIGRATION_SEALER_ROLE_MISSING"
  | "MIGRATION_TRANSACTION_LOST"
  | "MIGRATION_UNKNOWN_APPLIED";

export interface AppliedMigrationRecord {
  readonly appliedAt: string;
  readonly appliedOrder: number;
  readonly checksum: string;
  readonly identity: string;
  readonly index: number;
  readonly moduleId: string;
  readonly tag: string;
}

export interface MigrationHistoryInsert {
  readonly checksum: string;
  readonly identity: string;
  readonly index: number;
  readonly moduleId: string;
  readonly tag: string;
}

export interface MigrationTransaction {
  ensureHistoryTable(): Promise<void>;
  /**
   * Executes one migration's **complete** SQL exactly as packaged, in a single call, inside the
   * caller's transaction. Never a fragment: the runner does not split migration SQL, so the
   * implementation must pass the string through to PostgreSQL unmodified.
   */
  executeMigrationSql(sql: string): Promise<void>;
  insertAppliedMigration(migration: MigrationHistoryInsert): Promise<void>;
  /**
   * Confirms the transaction runs as the plan's owner role, and that the role is not a superuser
   * (ADR 0084 §1). Required only when the caller asks for privileges to be reconciled.
   */
  assertMigrationRole?(plan: MigrationPrivilegePlan): Promise<void>;
  /**
   * Split-role mode: confirms, before anything changes, that every module that is installed or has
   * left tables has its database roles, and that what is a module's belongs to the owner of its tables
   * (ADR 0153 §6). Only provisioning can repair that, so the run stops and names it.
   */
  assertModuleRoles?(plan: MigrationPrivilegePlan): Promise<void>;
  /**
   * Split-role mode: what is wrong with the role this module's migrations run as, or what it may do
   * beyond the module's own objects, as sanitized findings. The runner asks before any of that module's
   * SQL runs and refuses it: reconciliation would take a grant back only afterwards. Empty when it is
   * as provisioning makes it.
   */
  findModuleRoleProblems?(
    plan: MigrationPrivilegePlan,
    moduleId: string,
  ): Promise<readonly string[]>;
  /**
   * Split-role mode: until `run` is done, `executeMigrationSql` runs what it is given as the owner of
   * this module's tables, who may create in schema `public` only for as long (ADR 0153 §5). What the
   * module's migrations set for the session is undone at the end.
   */
  asModule?(
    plan: MigrationPrivilegePlan,
    moduleId: string,
    run: () => Promise<void>,
  ): Promise<void>;
  /** Brings every grant to exactly the privilege manifest, inside this transaction (ADR 0084 §2). */
  reconcilePrivileges?(plan: MigrationPrivilegePlan): Promise<void>;
  /**
   * Every deferrable trigger that is not one of Core's own (`CORE_TRIGGER_MANIFEST`), on any table,
   * as sanitized findings (P3). Its function is a module's code, and a deferred one runs at
   * `COMMIT`, as the owner, after every check here; firing deferred work earlier can't help, because
   * a trigger can defer itself again. So none may exist, whether or not this run added it. The runner
   * asks after each module's migrations and, in every run, last before commit.
   */
  findDeferrableModuleTriggers?(): Promise<readonly string[]>;
  /**
   * The Core-object guard (database trust boundaries P3): a digest of the tuple identity of every
   * catalog row that describes one of Core's objects. Taken before and after each module's
   * migrations; any difference means the module changed Core's objects, even if it undid the change.
   */
  readCoreObjectState?(): Promise<string>;
  /**
   * The allow list (P3, W15): every object outside Core that no module may create, as sanitized
   * findings (Doctor's `database.owner-rights`, read inside this transaction). Empty when there is
   * none.
   */
  findDisallowedModuleObjects?(modulePrefixes: readonly string[]): Promise<readonly string[]>;
  /**
   * Every relation, function and type in schema `public`, by name. The runner compares what is there
   * before and after a module's migrations: what they add must carry that module's prefix.
   */
  readSchemaObjects?(): Promise<readonly SchemaObject[]>;
  /**
   * Protections intact at commit (P3): the security audit's integrity check, and in split-role mode
   * the privilege comparison, inside this transaction after reconciliation. Each problem as one
   * sanitized line; empty when everything holds.
   */
  verifyProtections?(input: MigrationProtectionCheck): Promise<readonly string[]>;
  /**
   * Records the run in the security audit, inside this transaction, once every pending migration
   * has applied (ADR 0080 §3's `migrations.apply`): one record per migration, so a run that rolls
   * back records nothing, and a record that cannot be written rolls the run back. An implementation
   * against a database whose audit store does not exist yet records nothing.
   */
  recordAppliedMigrations?(input: MigrationAuditInput): Promise<void>;
}

/** Something in schema `public`: catalog identifiers only. */
export interface SchemaObject {
  readonly kind: "function" | "relation" | "type";
  /** Its own name, which says whose it is. */
  readonly name: string;
  /** The name with a function's argument types, for a message. */
  readonly described: string;
}

/** What the protections check before commit covers (database trust boundaries P3). */
export interface MigrationProtectionCheck {
  /** Split-role mode only: compare the grants with the manifest, as Doctor does. */
  readonly privileges?: MigrationPrivilegePlan;
  readonly modulePrefixes: readonly string[];
}

/** What a run's audit records name: the migrations it applied, and the run's correlation id. */
export interface MigrationAuditInput {
  readonly migrations: readonly { readonly moduleId: string; readonly identity: string }[];
  readonly correlationId?: string | undefined;
}

/**
 * What split-role mode needs to know (ADR 0084): the role the migration connection must be, and
 * the role, and installed modules' table prefixes, that grants are reconciled for.
 */
export interface MigrationPrivilegePlan {
  /** The database, which names each module's roles (ADR 0153 §1). The run refuses while one of them
   * does not exist. */
  readonly databaseName: string;
  readonly ownerRole: string;
  readonly runtimeRole: string;
  /** The audit worker's role (ADR 0084 P4). Reconciliation refuses while it does not exist. */
  readonly sealerRole: string;
  readonly modulePrefixes: readonly string[];
}

export interface MigrationDatabaseSession {
  acquireMigrationLock(timeoutMs: number): Promise<boolean>;
  close(): Promise<void>;
  readAppliedMigrations(): Promise<readonly AppliedMigrationRecord[]>;
  releaseMigrationLock(): Promise<void>;
  transaction<T>(operation: (transaction: MigrationTransaction) => Promise<T>): Promise<T>;
}

export interface MigrationDatabase {
  openSession(): Promise<MigrationDatabaseSession>;
}

export interface MigrationApproval {
  readonly checksum: string;
  readonly identity: string;
  readonly moduleId: string;
}

export interface MigrationApprovalProvider {
  getApprovals(required: readonly MigrationApproval[]): Promise<readonly MigrationApproval[]>;
}

export const denyAllMigrationApprovals: MigrationApprovalProvider = Object.freeze({
  getApprovals: async (): Promise<readonly MigrationApproval[]> => Object.freeze([]),
});

export type MigrationPlanStatus = "applied" | "approval-blocked" | "pending";

export interface MigrationPlanEntry {
  readonly approvalRequired: boolean;
  readonly checksum: string;
  readonly identity: string;
  readonly index: number;
  readonly moduleId: string;
  readonly status: MigrationPlanStatus;
  readonly tag: string;
}

/**
 * Applied history kept for a module that is not installed (ADR 0048): the module id and how many of
 * its migrations were applied. It is reported, never matched against an inventory, and never a
 * reason to refuse planning or applying anything else.
 */
export interface RetainedMigrationHistory {
  readonly appliedCount: number;
  readonly moduleId: string;
}

export interface MigrationPlanResult {
  readonly appliedCount: number;
  readonly approvalRequiredCount: number;
  readonly entries: readonly MigrationPlanEntry[];
  readonly pendingCount: number;
  /** Absent modules' applied history, ordered by module id; empty when every applied migration
   * belongs to Core or an installed module. */
  readonly retained: readonly RetainedMigrationHistory[];
}

export interface AppliedMigrationResult {
  readonly checksum: string;
  readonly identity: string;
  readonly index: number;
  readonly moduleId: string;
  readonly tag: string;
}

export interface MigrationApplyResult {
  readonly applied: readonly AppliedMigrationResult[];
  readonly appliedCount: number;
  readonly noOp: boolean;
  /** The runtime role whose grants were reconciled in the same transaction, in split-role mode
   * only. Absent in single-role mode, where nothing is granted. */
  readonly privilegesReconciledFor?: string;
  /** The sealer role whose grants were reconciled beside it (ADR 0084 P4), in split-role mode only. */
  readonly sealerPrivilegesReconciledFor?: string;
  /** The same report as `MigrationPlanResult.retained`, read under the migration lock. */
  readonly retained: readonly RetainedMigrationHistory[];
}

export interface PlanModuleMigrationsOptions {
  readonly aggregate: ModuleMigrationAggregate;
  readonly database: MigrationDatabase;
}

export interface ApplyModuleMigrationsOptions extends PlanModuleMigrationsOptions {
  readonly approvals?: MigrationApprovalProvider;
  /**
   * Whether the approvals are a whole plan: the pending migrations, read under the migration lock, must be
   * exactly the approved ones, destructive or not. A plan that has since grown, shrunk or changed is
   * refused whole, one with nothing left to apply included (ADR 0143 §4).
   */
  readonly exactPlan?: boolean;
  readonly lockTimeoutMs?: number;
  /**
   * Split-role mode (ADR 0084). The transaction first confirms it runs as `ownerRole`, and after the
   * last pending migration reconciles the runtime role's grants. It does so even when nothing is
   * pending, so applying again also repairs privilege drift. Omitted, the runner is in single-role
   * mode and grants nothing, exactly as before.
   */
  readonly privileges?: MigrationPrivilegePlan;
  /**
   * An operator's run (`pnpm migrations:apply`): its migrations are recorded in the security audit
   * as `migrations.apply`, with this correlation id (ADR 0080 §3: "an operator ran it"). Omitted by
   * every other caller of the runner (tests and tooling), which records nothing.
   */
  readonly operatorRun?: { readonly correlationId: string };
}

const errorMessages: Readonly<Record<MigrationRunnerErrorCode, string>> = Object.freeze({
  MIGRATION_APPROVAL_LOOKUP_FAILED: "Migration approval lookup failed.",
  MIGRATION_APPROVAL_REQUIRED: "A pending migration requires an exact destructive-change approval.",
  MIGRATION_AUDIT_FAILED:
    "The migration run could not be recorded in the security audit; nothing was committed. Run pnpm doctor for the cause.",
  MIGRATION_CHECKSUM_MISMATCH: "An applied migration checksum does not match packaged inventory.",
  MIGRATION_CLEANUP_FAILED: "Migration database cleanup failed.",
  MIGRATION_CONFIGURATION_INVALID: "Migration configuration is invalid.",
  MIGRATION_CONNECTION_FAILED: "The migration database connection failed.",
  MIGRATION_CORE_OBJECTS_CHANGED:
    "A module migration changed one of Core's objects; nothing was committed. A module's migrations may change only that module's own objects (database trust boundaries P3).",
  MIGRATION_EXECUTION_FAILED: "Migration execution failed.",
  MIGRATION_HISTORY_INVALID: "Applied migration history is invalid.",
  MIGRATION_HISTORY_READ_FAILED: "Applied migration history could not be read.",
  MIGRATION_LOCK_FAILED: "The Ekklesia migration lock operation failed.",
  MIGRATION_LOCK_TIMEOUT: "Timed out while waiting for the Ekklesia migration lock.",
  MIGRATION_MODULE_IDS_OVERLAP:
    "Two modules have names from which their tables' names could not be told apart; nothing was applied. A removed module counts, because its tables stay. Take one of them out of module storage.",
  MIGRATION_MODULE_ROLES_MISSING:
    "A module does not have the database roles it needs, its tables do not belong to them, or its migrations could reach more than the module's own; nothing was applied. Provision the database roles again (ADR 0153: the reference deployment's scripts/provision-database.sh, or pnpm database:provision), then apply migrations.",
  MIGRATION_OBJECTS_NOT_ALLOWED:
    "A module migration created an object no module may create; nothing was committed (database trust boundaries P3).",
  MIGRATION_PLAN_CHANGED:
    "An approved migration is no longer pending, so the approved plan is not applied.",
  MIGRATION_PRIVILEGES_FAILED:
    "Database privileges could not be reconciled; nothing was committed. Run pnpm doctor for the cause.",
  MIGRATION_PROTECTIONS_FAILED:
    "The audit's protections or the database privileges were not intact before commit; nothing was committed. Run pnpm doctor for the cause.",
  MIGRATION_ROLE_INVALID:
    "The migration connection is not this database's owner role, or that role is a superuser; nothing was applied. Migrations run as the owner role, through EKKLESIA_MIGRATION_DATABASE_URL (the reference deployment's migrations service).",
  MIGRATION_SAFETY_CHECK_FAILED:
    "The migration's safety checks could not be completed; nothing was committed.",
  MIGRATION_SEALER_ROLE_MISSING:
    "The audit worker's sealer role does not exist, so its grants cannot be reconciled; nothing was committed. Provision the database roles again (ADR 0084 P4: the reference deployment's scripts/provision-database.sh, or pnpm database:provision), then apply migrations.",
  MIGRATION_TRANSACTION_LOST:
    "A migration left the migration's transaction; the run was stopped. Migrations may not contain transaction control (COMMIT, ROLLBACK, BEGIN, SAVEPOINT, and the like).",
  MIGRATION_UNKNOWN_APPLIED:
    "Applied migration history contains an identity absent from packaged inventory.",
});

/** How many findings an error's message names; `details` keeps every one. */
const MIGRATION_ERROR_DETAILS_SHOWN = 3;

export interface MigrationRunnerErrorContext {
  readonly migrationIdentity?: string;
  /** The module whose migrations a safety check refused (P3). */
  readonly moduleId?: string;
  /** Sanitized findings: catalog identifiers and fixed wording, never SQL or a value. */
  readonly details?: readonly string[];
}

export class MigrationRunnerError extends Error {
  readonly code: MigrationRunnerErrorCode;
  readonly migrationIdentity?: string;
  readonly moduleId?: string;
  readonly details?: readonly string[];

  constructor(code: MigrationRunnerErrorCode, context?: string | MigrationRunnerErrorContext) {
    const resolved: MigrationRunnerErrorContext =
      typeof context === "string" ? { migrationIdentity: context } : (context ?? {});
    const details = resolved.details ?? [];
    const shown = details.slice(0, MIGRATION_ERROR_DETAILS_SHOWN);
    const more = details.length - shown.length;
    const suffix = [
      ...(resolved.moduleId === undefined ? [] : [` Module: ${resolved.moduleId}.`]),
      ...(resolved.migrationIdentity === undefined
        ? []
        : [` Migration: ${resolved.migrationIdentity}.`]),
      ...(shown.length === 0
        ? []
        : [` Found: ${shown.join(" ")}${more > 0 ? ` … and ${more} more.` : ""}`]),
    ].join("");
    super(`${errorMessages[code]}${suffix}`);
    this.name = "MigrationRunnerError";
    this.code = code;
    if (resolved.migrationIdentity !== undefined) {
      this.migrationIdentity = resolved.migrationIdentity;
    }
    if (resolved.moduleId !== undefined) {
      this.moduleId = resolved.moduleId;
    }
    if (details.length > 0) {
      this.details = Object.freeze([...details]);
    }
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

function runnerError(
  code: MigrationRunnerErrorCode,
  context?: string | MigrationRunnerErrorContext,
): MigrationRunnerError {
  return new MigrationRunnerError(code, context);
}

/**
 * What a module's migrations added that doesn't carry the module's prefix (ADR 0153 §5): a grant, and
 * whose tables they are, follow the name, so another module's name would hand it to that module.
 */
function wronglyNamedObjects(
  before: readonly SchemaObject[],
  after: readonly SchemaObject[],
  modulePrefix: string,
  knownPrefixes: readonly string[],
): readonly string[] {
  const key = (object: SchemaObject) => `${object.kind} ${object.described}`;
  const existing = new Set(before.map(key));
  return after
    .filter(
      (object) =>
        !existing.has(key(object)) &&
        owningModulePrefix(object.name, [...knownPrefixes, modulePrefix]) !== modulePrefix,
    )
    .map(
      (object) =>
        `${object.kind[0]?.toUpperCase()}${object.kind.slice(1)} public.${object.described} does not carry the module's own prefix, ${modulePrefix}.`,
    );
}

/** Consecutive pending migrations of one source: Core first, then each module, as discovered. */
function groupBySource(pending: readonly DiscoveredModuleMigration[]): readonly {
  readonly moduleId: string;
  readonly migrations: readonly DiscoveredModuleMigration[];
}[] {
  const groups: { moduleId: string; migrations: DiscoveredModuleMigration[] }[] = [];
  for (const migration of pending) {
    const last = groups.at(-1);
    if (last !== undefined && last.moduleId === migration.moduleId) {
      last.migrations.push(migration);
    } else {
      groups.push({ moduleId: migration.moduleId, migrations: [migration] });
    }
  }
  return groups;
}

/**
 * The installed modules' table prefixes, from the same inventory the migrations came from: every
 * discovered module, and every module the inventory holds migrations for.
 */
function inventoryModulePrefixes(aggregate: ModuleMigrationAggregate): readonly string[] {
  const ids = new Set([
    ...aggregate.discoveredModules.map((module) => module.manifest.id),
    ...aggregate.modules
      .map((module) => module.moduleId)
      .filter((moduleId) => moduleId !== CORE_MIGRATION_SOURCE_ID),
  ]);
  return modulePrefixesOf([...ids].sort());
}

function modulePrefixesOf(moduleIds: readonly string[]): readonly string[] {
  return Object.freeze(
    moduleIds.flatMap((id) => {
      try {
        return [moduleTablePrefix(id as ModuleId)];
      } catch {
        // Not a valid module id, so never a real installed module's: no prefix is admitted for it.
        return [];
      }
    }),
  );
}

/**
 * Whether, after this run, the database holds this release's Core: the inventory's Core reaches
 * {@link NEWEST_CORE_MIGRATION_TAG}, and that migration is applied or applied now. The checks before
 * commit describe exactly that state. Decided from the caller's inventory, never from what the
 * database says: `pnpm migrations:apply` always passes the release's whole Core, and a caller that
 * applies Core only partway, to reach an earlier release's state, leaves it false.
 */
function releaseCoreAfterRun(
  applied: ReadonlyMap<string, unknown> | ReadonlySet<string>,
  pending: readonly DiscoveredModuleMigration[],
): boolean {
  const identity = `${CORE_MIGRATION_SOURCE_ID}:${NEWEST_CORE_MIGRATION_TAG}`;
  return applied.has(identity) || pending.some((migration) => migration.identity === identity);
}

function freezeHistoryInsert(migration: DiscoveredModuleMigration): MigrationHistoryInsert {
  return Object.freeze({
    checksum: migration.checksum,
    identity: migration.identity,
    index: migration.index,
    moduleId: migration.moduleId,
    tag: migration.tag,
  });
}

function freezeResultMigration(migration: DiscoveredModuleMigration): AppliedMigrationResult {
  return Object.freeze({
    checksum: migration.checksum,
    identity: migration.identity,
    index: migration.index,
    moduleId: migration.moduleId,
    tag: migration.tag,
  });
}

function knownMigration(
  inventory: ReadonlyMap<string, DiscoveredModuleMigration>,
  identity: unknown,
): DiscoveredModuleMigration | undefined {
  return typeof identity === "string" ? inventory.get(identity) : undefined;
}

function validateHistoryRecordShape(record: AppliedMigrationRecord): void {
  if (
    typeof record !== "object" ||
    record === null ||
    typeof record.appliedAt !== "string" ||
    record.appliedAt.length === 0 ||
    Number.isNaN(Date.parse(record.appliedAt)) ||
    !Number.isSafeInteger(record.appliedOrder) ||
    record.appliedOrder < 1 ||
    typeof record.checksum !== "string" ||
    typeof record.identity !== "string" ||
    !Number.isSafeInteger(record.index) ||
    record.index < 0 ||
    typeof record.moduleId !== "string" ||
    typeof record.tag !== "string"
  ) {
    throw runnerError("MIGRATION_HISTORY_INVALID");
  }
}

interface ValidatedAppliedHistory {
  /** Identities of applied migrations that belong to Core or an installed module. */
  readonly applied: ReadonlySet<string>;
  readonly retained: readonly RetainedMigrationHistory[];
}

/**
 * Every module id this inventory treats as installed: each discovered module, whether or not it
 * owns migrations, every module that contributed migrations, and always Core. A module counts as
 * absent only when it is none of these, so a module that is installed but no longer ships its old
 * migrations stays strict, and Core's history can never be classified as an absent module's.
 */
function installedMigrationSources(aggregate: ModuleMigrationAggregate): ReadonlySet<string> {
  return new Set<string>([
    CORE_MIGRATION_SOURCE_ID,
    ...aggregate.discoveredModules.map((module) => module.manifest.id),
    ...aggregate.modules.map((module) => module.moduleId),
  ]);
}

function freezeRetained(counts: ReadonlyMap<string, number>): readonly RetainedMigrationHistory[] {
  return Object.freeze(
    [...counts.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([moduleId, appliedCount]) => Object.freeze({ appliedCount, moduleId })),
  );
}

function validateAppliedHistoryUnchecked(
  aggregate: ModuleMigrationAggregate,
  history: readonly AppliedMigrationRecord[],
): ValidatedAppliedHistory {
  if (!Array.isArray(history)) {
    throw runnerError("MIGRATION_HISTORY_INVALID");
  }

  const inventory = new Map(
    aggregate.migrations.map((migration) => [migration.identity, migration]),
  );
  const installed = installedMigrationSources(aggregate);
  const applied = new Set<string>();
  const retained = new Map<string, number>();
  const seenOrders = new Set<number>();
  const seenIdentities = new Set<string>();
  const seenModuleIndexes = new Set<string>();
  const seenModuleTags = new Set<string>();
  let previousOrder = 0;

  for (const record of history) {
    validateHistoryRecordShape(record);
    if (
      record.appliedOrder <= previousOrder ||
      seenOrders.has(record.appliedOrder) ||
      seenIdentities.has(record.identity) ||
      seenModuleIndexes.has(`${record.moduleId}\u0000${record.index}`) ||
      seenModuleTags.has(`${record.moduleId}\u0000${record.tag}`)
    ) {
      throw runnerError("MIGRATION_HISTORY_INVALID");
    }
    previousOrder = record.appliedOrder;
    seenOrders.add(record.appliedOrder);
    seenIdentities.add(record.identity);
    seenModuleIndexes.add(`${record.moduleId}\u0000${record.index}`);
    seenModuleTags.add(`${record.moduleId}\u0000${record.tag}`);

    const migration = knownMigration(inventory, record.identity);
    if (!migration) {
      if (installed.has(record.moduleId)) {
        // Core, or a module that is installed now: its history is strict, exactly as ADR 0009
        // established. A migration it no longer ships is a downgrade or a rewritten package.
        throw runnerError("MIGRATION_UNKNOWN_APPLIED");
      }
      // An absent module's history (ADR 0048): retained and reported, never repaired, deleted, or
      // matched against anything. It must still name its own module and tag, so a corrupt row is
      // never mistaken for one.
      if (record.identity !== `${record.moduleId}:${record.tag}`) {
        throw runnerError("MIGRATION_HISTORY_INVALID");
      }
      retained.set(record.moduleId, (retained.get(record.moduleId) ?? 0) + 1);
      continue;
    }
    if (
      record.moduleId !== migration.moduleId ||
      record.tag !== migration.tag ||
      record.index !== migration.index
    ) {
      throw runnerError("MIGRATION_HISTORY_INVALID", migration.identity);
    }
    if (record.checksum !== migration.checksum) {
      throw runnerError("MIGRATION_CHECKSUM_MISMATCH", migration.identity);
    }
    applied.add(record.identity);
  }

  // Whose an object is, its name says (ADR 0153), so it has to say so whatever is installed later.
  const overlapping = overlappingModules(
    [...installed].filter((moduleId) => moduleId !== CORE_MIGRATION_SOURCE_ID),
    [...retained.keys()],
  );
  if (overlapping.length > 0) {
    throw runnerError("MIGRATION_MODULE_IDS_OVERLAP", {
      details: overlapping.map(({ shorter, longer }) => `${shorter} and ${longer}.`),
    });
  }

  for (const module of aggregate.modules) {
    const moduleHistory = history.filter((record) => record.moduleId === module.moduleId);
    for (const [position, record] of moduleHistory.entries()) {
      if (record.identity !== module.migrations[position]?.identity) {
        const migration = knownMigration(inventory, record.identity);
        throw runnerError("MIGRATION_HISTORY_INVALID", migration?.identity);
      }
    }
  }

  return Object.freeze({ applied, retained: freezeRetained(retained) });
}

function validateAppliedHistory(
  aggregate: ModuleMigrationAggregate,
  history: readonly AppliedMigrationRecord[],
): ValidatedAppliedHistory {
  try {
    return validateAppliedHistoryUnchecked(aggregate, history);
  } catch (error) {
    if (error instanceof MigrationRunnerError) {
      throw error;
    }
    throw runnerError("MIGRATION_HISTORY_INVALID");
  }
}

function planFromHistory(
  aggregate: ModuleMigrationAggregate,
  history: readonly AppliedMigrationRecord[],
): MigrationPlanResult {
  const { applied, retained } = validateAppliedHistory(aggregate, history);
  const entries = Object.freeze(
    aggregate.migrations.map((migration): MigrationPlanEntry => {
      const isApplied = applied.has(migration.identity);
      const status: MigrationPlanStatus = isApplied
        ? "applied"
        : migration.approvalRequired
          ? "approval-blocked"
          : "pending";
      return Object.freeze({
        approvalRequired: migration.approvalRequired,
        checksum: migration.checksum,
        identity: migration.identity,
        index: migration.index,
        moduleId: migration.moduleId,
        status,
        tag: migration.tag,
      });
    }),
  );
  const appliedCount = entries.filter((entry) => entry.status === "applied").length;
  const approvalRequiredCount = entries.filter(
    (entry) => entry.status === "approval-blocked",
  ).length;
  return Object.freeze({
    appliedCount,
    approvalRequiredCount,
    entries,
    pendingCount: entries.length - appliedCount,
    retained,
  });
}

async function closeSession(
  session: MigrationDatabaseSession,
  primaryError: unknown,
): Promise<void> {
  try {
    await session.close();
  } catch {
    if (primaryError === undefined) {
      throw runnerError("MIGRATION_CLEANUP_FAILED");
    }
  }
}

export async function planModuleMigrations(
  options: PlanModuleMigrationsOptions,
): Promise<MigrationPlanResult> {
  let session: MigrationDatabaseSession;
  try {
    session = await options.database.openSession();
  } catch {
    throw runnerError("MIGRATION_CONNECTION_FAILED");
  }

  let primaryError: unknown;
  try {
    let history: readonly AppliedMigrationRecord[];
    try {
      history = await session.readAppliedMigrations();
    } catch {
      throw runnerError("MIGRATION_HISTORY_READ_FAILED");
    }
    return planFromHistory(options.aggregate, history);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    await closeSession(session, primaryError);
  }
}

function validateLockTimeout(lockTimeoutMs: number): void {
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs <= 0) {
    throw runnerError("MIGRATION_CONFIGURATION_INVALID");
  }
}

function approvalRequest(migration: DiscoveredModuleMigration): MigrationApproval {
  return Object.freeze({
    checksum: migration.checksum,
    identity: migration.identity,
    moduleId: migration.moduleId,
  });
}

async function preflightApprovals(
  pending: readonly DiscoveredModuleMigration[],
  provider: MigrationApprovalProvider,
  exactPlan: boolean,
): Promise<void> {
  const required = Object.freeze(
    pending.filter((migration) => exactPlan || migration.approvalRequired).map(approvalRequest),
  );
  if (required.length === 0 && !exactPlan) {
    return;
  }

  let supplied: readonly MigrationApproval[];
  try {
    supplied = await provider.getApprovals(required);
  } catch {
    throw runnerError("MIGRATION_APPROVAL_LOOKUP_FAILED");
  }
  const approvalKeys = new Set<string>();
  try {
    if (!Array.isArray(supplied)) {
      throw new TypeError("Invalid migration approval response.");
    }
    for (const approval of supplied) {
      if (
        typeof approval === "object" &&
        approval !== null &&
        typeof approval.moduleId === "string" &&
        typeof approval.identity === "string" &&
        typeof approval.checksum === "string"
      ) {
        approvalKeys.add(
          `${approval.moduleId}\u0000${approval.identity}\u0000${approval.checksum}`,
        );
      }
    }
  } catch {
    throw runnerError("MIGRATION_APPROVAL_LOOKUP_FAILED");
  }

  for (const request of required) {
    const key = `${request.moduleId}\u0000${request.identity}\u0000${request.checksum}`;
    if (!approvalKeys.has(key)) {
      throw runnerError("MIGRATION_APPROVAL_REQUIRED", request.identity);
    }
  }
  if (exactPlan && approvalKeys.size !== required.length) {
    throw runnerError("MIGRATION_PLAN_CHANGED");
  }
}

async function cleanupApplySession(
  session: MigrationDatabaseSession,
  lockAcquired: boolean,
  primaryError: unknown,
): Promise<void> {
  let cleanupFailed = false;
  if (lockAcquired) {
    try {
      await session.releaseMigrationLock();
    } catch {
      cleanupFailed = true;
    }
  }
  try {
    await session.close();
  } catch {
    cleanupFailed = true;
  }
  if (cleanupFailed && primaryError === undefined) {
    throw runnerError("MIGRATION_CLEANUP_FAILED");
  }
}

export async function applyModuleMigrations(
  options: ApplyModuleMigrationsOptions,
): Promise<MigrationApplyResult> {
  const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_MIGRATION_LOCK_TIMEOUT_MS;
  validateLockTimeout(lockTimeoutMs);

  let session: MigrationDatabaseSession;
  try {
    session = await options.database.openSession();
  } catch {
    throw runnerError("MIGRATION_CONNECTION_FAILED");
  }

  let lockAcquired = false;
  let primaryError: unknown;
  try {
    try {
      lockAcquired = await session.acquireMigrationLock(lockTimeoutMs);
    } catch {
      throw runnerError("MIGRATION_LOCK_FAILED");
    }
    if (!lockAcquired) {
      throw runnerError("MIGRATION_LOCK_TIMEOUT");
    }

    let history: readonly AppliedMigrationRecord[];
    try {
      history = await session.readAppliedMigrations();
    } catch {
      throw runnerError("MIGRATION_HISTORY_READ_FAILED");
    }
    const { applied, retained } = validateAppliedHistory(options.aggregate, history);
    const pending = Object.freeze(
      options.aggregate.migrations.filter((migration) => !applied.has(migration.identity)),
    );
    await preflightApprovals(
      pending,
      options.approvals ?? denyAllMigrationApprovals,
      options.exactPlan ?? false,
    );

    const privileges = options.privileges;
    if (pending.length === 0 && privileges === undefined) {
      return Object.freeze({ applied: Object.freeze([]), appliedCount: 0, noOp: true, retained });
    }

    const modulePrefixes = inventoryModulePrefixes(options.aggregate);
    const groups = groupBySource(pending);
    const releaseCore = releaseCoreAfterRun(applied, pending);

    let executingIdentity: string | undefined;
    let stage: "audit" | "migrations" | "module-roles" | "privileges" | "protections" | "role" =
      "role";
    let unsupported = false;
    let refusal: MigrationRunnerError | undefined;
    const refuse = (error: MigrationRunnerError): never => {
      refusal = error;
      throw error;
    };
    // A P3 safety check that can't complete stops the run. Recorded here, because the database's
    // transaction reports anything thrown inside it as its own failure.
    let safetyFailed = false;
    const safetyCheck = async <T>(check: () => Promise<T> | undefined): Promise<T | undefined> => {
      try {
        return await check();
      } catch {
        safetyFailed = true;
        throw runnerError("MIGRATION_SAFETY_CHECK_FAILED");
      }
    };
    try {
      await session.transaction(async (transaction) => {
        // Refuses a deferrable trigger that isn't Core's (P3): before the first module's migrations
        // and last before commit, naming none; after a module's migrations, naming that module.
        const refuseDeferrableTriggers = async (moduleId?: string): Promise<void> => {
          if (transaction.findDeferrableModuleTriggers === undefined) {
            return;
          }
          const deferrable =
            (await safetyCheck(() => transaction.findDeferrableModuleTriggers?.())) ?? [];
          if (deferrable.length > 0) {
            refuse(
              runnerError("MIGRATION_OBJECTS_NOT_ALLOWED", {
                details: deferrable,
                ...(moduleId === undefined ? {} : { moduleId }),
              }),
            );
          }
        };
        if (privileges !== undefined) {
          if (
            transaction.assertMigrationRole === undefined ||
            transaction.assertModuleRoles === undefined ||
            transaction.findModuleRoleProblems === undefined ||
            transaction.asModule === undefined ||
            transaction.reconcilePrivileges === undefined
          ) {
            unsupported = true;
            throw runnerError("MIGRATION_CONFIGURATION_INVALID");
          }
          await transaction.assertMigrationRole(privileges);
          stage = "module-roles";
          await transaction.assertModuleRoles(privileges);
        }
        stage = "migrations";
        if (pending.length > 0) {
          await transaction.ensureHistoryTable();
        }
        // The allow list refuses any **new** object outside it (ADR 0084 §4, property 5). What was
        // already there is read just before the first module's migrations, after Core's: it is no
        // module's doing in this run, and Doctor's database.owner-rights reports it on every run.
        let existing: ReadonlySet<string> | undefined;
        let modulesStarted = false;
        for (const group of groups) {
          const guarded = group.moduleId !== CORE_MIGRATION_SOURCE_ID;
          if (guarded && !modulesStarted) {
            modulesStarted = true;
            // A deferrable trigger already there is no module's doing in this run: refused before
            // any module's SQL runs, naming none, so one found after a module's migrations is
            // that module's.
            await refuseDeferrableTriggers();
          }
          if (
            guarded &&
            existing === undefined &&
            transaction.findDisallowedModuleObjects !== undefined
          ) {
            existing = new Set(
              (await safetyCheck(() =>
                transaction.findDisallowedModuleObjects?.(modulePrefixes),
              )) ?? [],
            );
          }
          if (guarded && privileges !== undefined) {
            // After Core's migrations and every module's before this one, which may have given it
            // something, and before any SQL of its own.
            const problems =
              (await safetyCheck(() =>
                transaction.findModuleRoleProblems?.(privileges, group.moduleId),
              )) ?? [];
            if (problems.length > 0) {
              refuse(
                runnerError("MIGRATION_MODULE_ROLES_MISSING", {
                  details: problems,
                  moduleId: group.moduleId,
                }),
              );
            }
          }
          const before =
            guarded && transaction.readCoreObjectState !== undefined
              ? await safetyCheck(() => transaction.readCoreObjectState?.())
              : undefined;
          const objectsBefore = guarded
            ? await safetyCheck(() => transaction.readSchemaObjects?.())
            : undefined;
          const migrate = async (): Promise<void> => {
            for (const migration of group.migrations) {
              executingIdentity = migration.identity;
              // PostgreSQL parses the batch, not this runner. Drizzle's `--> statement-breakpoint`
              // lines are ordinary `--` comments to the server, so sending the migration whole keeps
              // the marker's bytes meaningful wherever they legitimately appear — inside a string
              // literal, a dollar-quoted function body, a quoted identifier, or a comment — while a
              // literal `split` on those bytes tore such a migration into fragments that were no
              // longer valid SQL. Deliberately not a homegrown SQL lexer and not a new parser
              // dependency: the database already has the only correct parser.
              await transaction.executeMigrationSql(migration.sql);
              await transaction.insertAppliedMigration(freezeHistoryInsert(migration));
            }
            executingIdentity = undefined;
          };
          if (guarded && privileges !== undefined && transaction.asModule !== undefined) {
            await transaction.asModule(privileges, group.moduleId, migrate);
          } else {
            await migrate();
          }
          if (!guarded) {
            continue;
          }
          if (before !== undefined) {
            const after = await safetyCheck(() => transaction.readCoreObjectState?.());
            if (after !== before) {
              refuse(runnerError("MIGRATION_CORE_OBJECTS_CHANGED", { moduleId: group.moduleId }));
            }
          }
          if (transaction.findDisallowedModuleObjects !== undefined) {
            const found = (
              (await safetyCheck(() =>
                transaction.findDisallowedModuleObjects?.(modulePrefixes),
              )) ?? []
            ).filter((finding) => existing?.has(finding) !== true);
            if (found.length > 0) {
              refuse(
                runnerError("MIGRATION_OBJECTS_NOT_ALLOWED", {
                  details: found,
                  moduleId: group.moduleId,
                }),
              );
            }
          }
          const [modulePrefix] = modulePrefixesOf([group.moduleId]);
          if (objectsBefore !== undefined && modulePrefix !== undefined) {
            const misnamed = wronglyNamedObjects(
              objectsBefore,
              (await safetyCheck(() => transaction.readSchemaObjects?.())) ?? [],
              modulePrefix,
              [...modulePrefixes, ...modulePrefixesOf(retained.map((module) => module.moduleId))],
            );
            if (misnamed.length > 0) {
              refuse(
                runnerError("MIGRATION_OBJECTS_NOT_ALLOWED", {
                  details: misnamed,
                  moduleId: group.moduleId,
                }),
              );
            }
          }
          await refuseDeferrableTriggers(group.moduleId);
        }
        if (
          options.operatorRun !== undefined &&
          pending.length > 0 &&
          transaction.recordAppliedMigrations !== undefined
        ) {
          stage = "audit";
          await transaction.recordAppliedMigrations({
            correlationId: options.operatorRun.correlationId,
            migrations: pending.map((migration) => ({
              identity: migration.identity,
              moduleId: migration.moduleId,
            })),
          });
        }
        if (privileges !== undefined && transaction.reconcilePrivileges !== undefined) {
          stage = "privileges";
          await transaction.reconcilePrivileges(privileges);
        }
        // Protections intact at commit: checked after the reconciliation, inside this transaction,
        // and the whole run rolls back on any problem (P3).
        if (transaction.verifyProtections !== undefined && releaseCore) {
          stage = "protections";
          const problems = await safetyCheck(() =>
            transaction.verifyProtections?.({
              modulePrefixes: privileges?.modulePrefixes ?? modulePrefixes,
              ...(privileges === undefined ? {} : { privileges }),
            }),
          );
          if (problems !== undefined && problems.length > 0) {
            refuse(runnerError("MIGRATION_PROTECTIONS_FAILED", { details: problems }));
          }
        }
        // No module code at commit, in every run: with or without module migrations, so one an
        // earlier release left can't run the work a Core migration, or anything else in this run,
        // queued for it. Last, so nothing queues work after it; refusing discards what is queued.
        await refuseDeferrableTriggers();
      });
    } catch (error) {
      if (refusal !== undefined) {
        throw refusal;
      }
      if (unsupported) {
        throw runnerError("MIGRATION_CONFIGURATION_INVALID");
      }
      if (safetyFailed) {
        throw runnerError("MIGRATION_SAFETY_CHECK_FAILED");
      }
      if (stage === "role") {
        throw runnerError("MIGRATION_ROLE_INVALID");
      }
      if (stage === "audit") {
        throw runnerError("MIGRATION_AUDIT_FAILED");
      }
      if (stage === "module-roles") {
        throw runnerError(
          (error as { code?: unknown }).code === "POSTGRES_MIGRATION_MODULE_ROLES_MISSING"
            ? "MIGRATION_MODULE_ROLES_MISSING"
            : "MIGRATION_SAFETY_CHECK_FAILED",
        );
      }
      if (stage === "privileges") {
        throw runnerError(
          (error as { code?: unknown }).code === "POSTGRES_MIGRATION_SEALER_ROLE_MISSING"
            ? "MIGRATION_SEALER_ROLE_MISSING"
            : "MIGRATION_PRIVILEGES_FAILED",
        );
      }
      if ((error as { code?: unknown }).code === "POSTGRES_MIGRATION_TRANSACTION_LOST") {
        throw runnerError("MIGRATION_TRANSACTION_LOST", executingIdentity);
      }
      throw runnerError("MIGRATION_EXECUTION_FAILED", executingIdentity);
    }

    const resultMigrations = Object.freeze(pending.map(freezeResultMigration));
    return Object.freeze({
      applied: resultMigrations,
      appliedCount: resultMigrations.length,
      noOp: pending.length === 0,
      ...(privileges === undefined
        ? {}
        : {
            privilegesReconciledFor: privileges.runtimeRole,
            sealerPrivilegesReconciledFor: privileges.sealerRole,
          }),
      retained,
    });
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    await cleanupApplySession(session, lockAcquired, primaryError);
  }
}
