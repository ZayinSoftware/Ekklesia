import { createHash } from "node:crypto";
import type { ModuleBlockedReason } from "@ekklesia/contracts";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import {
  appendSecurityAuditRecord,
  type SecurityAuditActor,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import {
  STARTUP_RECONCILIATION_RETRY_DELAYS_MS,
  type StartupReconciliation,
  type StartupReconciliationState,
  startStartupReconciliation,
} from "../audit/startup-reconciliation.js";
import { ekklesiaCoreModuleInventory, moduleInventorySchema } from "./inventory-schema.js";
import type { ModuleEligibility } from "./lifecycle.js";

export type ModuleInventoryDrizzleDatabase = NodePgDatabase<typeof moduleInventorySchema>;

/** A typed Drizzle view over an externally owned pool, like the other module views. */
export function createModuleInventoryView(pool: Pool): ModuleInventoryDrizzleDatabase {
  return drizzle(pool, { schema: moduleInventorySchema });
}

/**
 * A module's state as observed now (ADR 0086 §2). Three distinct states, because a disabled module
 * is neither blocked nor runnable: it is doing what an administrator decided, and that decision is
 * recorded by `module.disable` and `module.enable`.
 */
export type ObservedModuleState =
  | { readonly kind: "runnable" }
  | { readonly kind: "disabled" }
  | { readonly kind: "blocked"; readonly reason: ModuleBlockedReason };

/** One module as observed now: its manifest version and its state. */
export interface ObservedModule {
  readonly moduleId: string;
  readonly version: string;
  readonly state: ObservedModuleState;
}

/** The state an eligibility entry describes (`resolveModuleEligibility`). */
export function observedModuleState(
  entry: Pick<ModuleEligibility, "configured" | "eligible" | "blocked">,
): ObservedModuleState {
  if (!entry.configured.enabled) {
    return Object.freeze({ kind: "disabled" });
  }
  if (entry.blocked !== undefined) {
    return Object.freeze({ kind: "blocked", reason: entry.blocked.reason });
  }
  return Object.freeze({ kind: "runnable" });
}

export interface ReconcileModuleInventoryInput {
  /** Every module observed now. A module recorded before and absent here was removed. */
  readonly observed: readonly ObservedModule[];
  /** `system` at startup; the Account that installed a module, for a future live install. */
  readonly actor: SecurityAuditActor;
  readonly audit?: SecurityAuditRequestContext;
}

export type ModuleInventoryChange =
  | { readonly action: "module.discovered"; readonly moduleId: string; readonly version: string }
  | { readonly action: "module.removed"; readonly moduleId: string; readonly version: string }
  | {
      readonly action: "module.version.changed";
      readonly moduleId: string;
      readonly fromVersion: string;
      readonly toVersion: string;
    }
  | {
      readonly action: "module.blocked" | "module.unblocked";
      readonly moduleId: string;
      readonly reason: ModuleBlockedReason;
    };

/** A version as the audit can carry it (ADR 0086 §3). Exactly one of each pair is present. */
export interface RecordedModuleVersion {
  /** The release, everything before `+`. */
  readonly version?: string;
  /** SHA-256 of the release, when it is too long for an audit identifier. */
  readonly versionSha256?: string;
  /** The build metadata, everything after `+`, when there is any. */
  readonly build?: string;
  /** SHA-256 of the build metadata, when it is too long for an audit identifier. */
  readonly buildSha256?: string;
}

/** The audit's identifiers: a semantic version's characters all qualify, but not its `+`. */
const AUDIT_IDENTIFIER_MAX_LENGTH = 200;
const recordable = (value: string): boolean =>
  value.length <= AUDIT_IDENTIFIER_MAX_LENGTH && /^[A-Za-z0-9._:@/-]+$/u.test(value);
const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * How a record names a version: the release and its build metadata as separate fields, because the
 * audit's identifiers do not admit `+`. A part too long to be an identifier (semantic versions may
 * run to 256 characters) is carried as its SHA-256 in a field of its own, never mistaken for the
 * literal. Two builds of one release are therefore always told apart.
 */
export function recordedModuleVersion(full: string): RecordedModuleVersion {
  const plus = full.indexOf("+");
  const release = plus === -1 ? full : full.slice(0, plus);
  const build = plus === -1 ? undefined : full.slice(plus + 1);
  return Object.freeze({
    ...(recordable(release) ? { version: release } : { versionSha256: sha256(release) }),
    ...(build === undefined ? {} : recordable(build) ? { build } : { buildSha256: sha256(build) }),
  });
}

interface RecordedRow {
  readonly moduleId: string;
  readonly version: string;
  /** The state last observed while the module was enabled: null for runnable (or never enabled). */
  readonly blockedReason: string | null;
}

/**
 * What changed between the last recorded inventory and what is observed now, by module id.
 *
 * The recorded row keeps the state last seen **while enabled**. A disabled module is compared on
 * presence and version only: the administrator's decision has its own records, and the inventory
 * neither records it again nor forgets what it last saw while enabled. So `module.unblocked` means a
 * module last seen blocked is now enabled and runnable, and nothing else.
 */
export function diffModuleInventory(
  recorded: readonly RecordedRow[],
  observed: readonly ObservedModule[],
): readonly ModuleInventoryChange[] {
  const before = new Map(recorded.map((row) => [row.moduleId, row]));
  const now = new Map(observed.map((module) => [module.moduleId, module]));
  const changes: ModuleInventoryChange[] = [];
  for (const moduleId of [...new Set([...before.keys(), ...now.keys()])].sort()) {
    const previous = before.get(moduleId);
    const current = now.get(moduleId);
    if (current === undefined) {
      if (previous !== undefined) {
        changes.push({ action: "module.removed", moduleId, version: previous.version });
      }
      continue;
    }
    if (previous === undefined) {
      changes.push({ action: "module.discovered", moduleId, version: current.version });
      if (current.state.kind === "blocked") {
        changes.push({ action: "module.blocked", moduleId, reason: current.state.reason });
      }
      continue;
    }
    if (previous.version !== current.version) {
      changes.push({
        action: "module.version.changed",
        fromVersion: previous.version,
        moduleId,
        toVersion: current.version,
      });
    }
    if (current.state.kind === "blocked" && current.state.reason !== previous.blockedReason) {
      changes.push({ action: "module.blocked", moduleId, reason: current.state.reason });
    } else if (current.state.kind === "runnable" && previous.blockedReason !== null) {
      changes.push({
        action: "module.unblocked",
        moduleId,
        reason: previous.blockedReason as ModuleBlockedReason,
      });
    }
  }
  return Object.freeze(changes);
}

/** The row a module's inventory entry becomes: a disabled module keeps its last enabled state. */
function nextBlockedReason(
  current: ObservedModule,
  previous: RecordedRow | undefined,
): string | null {
  switch (current.state.kind) {
    case "blocked":
      return current.state.reason;
    case "runnable":
      return null;
    default:
      return previous?.blockedReason ?? null;
  }
}

function prefixed(prefix: string, version: RecordedModuleVersion): Record<string, string> {
  const capitalize = (key: string) => `${prefix}${key[0]?.toUpperCase()}${key.slice(1)}`;
  return Object.fromEntries(
    Object.entries(version).map(([key, value]) => [capitalize(key), value as string]),
  );
}

function recordInput(change: ModuleInventoryChange): Record<string, string> {
  switch (change.action) {
    case "module.discovered":
    case "module.removed":
      return { ...recordedModuleVersion(change.version) };
    case "module.version.changed":
      return {
        ...prefixed("from", recordedModuleVersion(change.fromVersion)),
        ...prefixed("to", recordedModuleVersion(change.toVersion)),
      };
    default:
      return { reason: change.reason };
  }
}

/**
 * Brings the module inventory to what is observed now, recording each difference (ADR 0080 §3, ADR
 * 0086 §3). One transaction: the table is locked first, so concurrent reconciliations serialize and
 * each change is recorded once; then the records and the rows commit together. A row is written
 * only when a record describes the change, so the capture triggers see exactly the changes the
 * records describe. Returns what it recorded.
 *
 * It records the difference from the last **recorded** inventory, and nothing in between: a state
 * that was observed only by runs whose reconciliation did not commit is never recorded.
 *
 * Startup calls this with actor `system`. Installing a module without a restart, when it exists,
 * calls it too, with the Account that installed it: the comparison has one home.
 */
export async function reconcileModuleInventory(
  db: ModuleInventoryDrizzleDatabase,
  input: ReconcileModuleInventoryInput,
): Promise<readonly ModuleInventoryChange[]> {
  const result = await reconcileUnderLock(db, input, {});
  // Unguarded, so never superseded.
  return result === "superseded" ? Object.freeze([]) : result;
}

/**
 * The guard a retry uses (ADR 0086 §3). Both run inside reconciliation's own transaction, after it
 * takes the table lock and reads the inventory, so nothing can change between the check and the
 * write:
 * - `onRead` is told what the lock-holding read found;
 * - `expected`, when given, is the inventory this process found on its first attempt. If the
 *   inventory now differs, another instance reconciled meanwhile, and its observation stands:
 *   nothing is written and nothing is recorded.
 */
interface ReconcileGuard {
  readonly expected?: readonly RecordedRow[];
  readonly onRead?: (recorded: readonly RecordedRow[]) => void;
}

async function reconcileUnderLock(
  db: ModuleInventoryDrizzleDatabase,
  input: ReconcileModuleInventoryInput,
  guard: ReconcileGuard,
): Promise<readonly ModuleInventoryChange[] | "superseded"> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE "ekklesia_core_module_inventory" IN SHARE ROW EXCLUSIVE MODE`);
    const recorded = await readModuleInventory(tx);
    guard.onRead?.(recorded);
    if (guard.expected !== undefined && !sameInventory(guard.expected, recorded)) {
      return "superseded";
    }
    const changes = diffModuleInventory(recorded, input.observed);
    const before = new Map(recorded.map((row) => [row.moduleId, row]));
    const now = new Map(input.observed.map((module) => [module.moduleId, module]));
    for (const moduleId of [...new Set(changes.map((change) => change.moduleId))].sort()) {
      const current = now.get(moduleId);
      if (current === undefined) {
        await tx
          .delete(ekklesiaCoreModuleInventory)
          .where(eq(ekklesiaCoreModuleInventory.moduleId, moduleId));
        continue;
      }
      const blockedReason = nextBlockedReason(current, before.get(moduleId));
      await tx
        .insert(ekklesiaCoreModuleInventory)
        .values({ blockedReason, moduleId, version: current.version })
        .onConflictDoUpdate({
          set: { blockedReason, observedAt: sql`now()`, version: current.version },
          target: ekklesiaCoreModuleInventory.moduleId,
        });
    }
    for (const change of changes) {
      await appendSecurityAuditRecord(tx, {
        action: change.action,
        actor: input.actor,
        ...securityAuditContextFields(input.audit),
        metadata: recordInput(change),
        targetId: change.moduleId,
      });
    }
    return changes;
  });
}

/** The recorded inventory, in module-id order. */
export async function readModuleInventory(
  db: Pick<ModuleInventoryDrizzleDatabase, "select">,
): Promise<readonly RecordedRow[]> {
  return db
    .select({
      blockedReason: ekklesiaCoreModuleInventory.blockedReason,
      moduleId: ekklesiaCoreModuleInventory.moduleId,
      version: ekklesiaCoreModuleInventory.version,
    })
    .from(ekklesiaCoreModuleInventory)
    .orderBy(asc(ekklesiaCoreModuleInventory.moduleId));
}

/** Retry delays after a failed reconciliation: then every last one, until it commits or is stopped. */
export const MODULE_INVENTORY_RETRY_DELAYS_MS: readonly number[] =
  STARTUP_RECONCILIATION_RETRY_DELAYS_MS;

export type ModuleInventoryReconciliationState = StartupReconciliationState;

export type ModuleInventoryReconciliation = StartupReconciliation;

export interface StartModuleInventoryReconciliationOptions {
  readonly db: ModuleInventoryDrizzleDatabase;
  readonly input: ReconcileModuleInventoryInput;
  /** Sanitized lines only: no error text, no value (the platform's logging rule). */
  readonly log: (line: string) => void;
  readonly delaysMs?: readonly number[];
}

function sameInventory(left: readonly RecordedRow[], right: readonly RecordedRow[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Records this process's observation (ADR 0086 §3), retrying while it cannot, with the shared startup
 * reconciliation loop (`core/src/audit/startup-reconciliation.ts`): the first attempt awaited, the
 * retries guarded by what it read.
 *
 * What this cannot do: a state observed only by processes whose every attempt failed is never
 * recorded. Doctor's `audit.inventory` reports an inventory that is not current.
 */
export async function startModuleInventoryReconciliation(
  options: StartModuleInventoryReconciliationOptions,
): Promise<ModuleInventoryReconciliation> {
  return startStartupReconciliation<readonly RecordedRow[]>({
    attempt: async (guard) => {
      const result = await reconcileUnderLock(options.db, options.input, {
        ...(guard.expected === undefined ? {} : { expected: guard.expected }),
        onRead: guard.onRead,
      });
      return result === "superseded" ? "superseded" : "recorded";
    },
    ...(options.delaysMs === undefined ? {} : { delaysMs: options.delaysMs }),
    log: options.log,
    messages: {
      failed:
        "The module inventory could not be recorded in the security audit; startup continues and the API retries. Until it is recorded, pnpm doctor's audit.inventory shows modules missing or at another version, but not a change of blocked state (ADR 0086).",
      recordedAfter: (failures) =>
        `The module inventory was recorded in the security audit after ${failures} failed attempt${failures === 1 ? "" : "s"} (ADR 0086).`,
      superseded:
        "The module inventory was recorded by another API instance; this instance stops retrying its own observation (ADR 0086).",
    },
  });
}
