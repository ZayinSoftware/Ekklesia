import type {
  ModuleAccountStatusLookup,
  ModuleDatabaseExecutor,
  ModuleId,
} from "@ekklesia/contracts";
import {
  type AccountDrizzleDatabase,
  type AccountReadAuditPool,
  createAccountDrizzleView,
  type DisplayNameQueryable,
} from "@ekklesia/core/account";
import {
  createSecurityAuditBoundaryRecorder,
  type SecurityAuditBoundaryRecorder,
  type SecurityAuditSealer,
  startSecurityAuditSealer,
} from "@ekklesia/core/audit";
import {
  type AuthorizationDrizzleDatabase,
  createAuthorizationDrizzleView,
} from "@ekklesia/core/authorization";
import {
  createDashboardDrizzleView,
  type DashboardDrizzleDatabase,
} from "@ekklesia/core/dashboard";
import {
  checkModuleSignIns,
  createValidatedPostgresClient,
  createValidatedPostgresPool,
  MODULE_POOL_CONNECTIONS,
  type ModuleDatabaseAccess,
  type PostgresPoolHandle,
  type PostgresPoolOptions,
} from "@ekklesia/core/database";
import { createDeviceDrizzleView, type DeviceDrizzleDatabase } from "@ekklesia/core/devices";
import type { ConnectEncryptionKeys } from "@ekklesia/core/encryption";
import { createIdentityDrizzleView, type IdentityDrizzleDatabase } from "@ekklesia/core/identity";
import {
  createInstallationDrizzleView,
  type InstallationDrizzleDatabase,
} from "@ekklesia/core/installation";
import {
  type AccountEventSubscription,
  createAccountStatusLookup,
  createModuleConfigurationView,
  createModuleDatabaseExecutor,
  createModuleInventoryView,
  createModuleLifecycleView,
  type EventDispatcher,
  type ModuleConfigurationDrizzleDatabase,
  type ModuleInventoryDrizzleDatabase,
  type ModuleLifecycleDrizzleDatabase,
  startAccountEventDispatcher,
} from "@ekklesia/core/modules";

export interface ApiDatabaseHandle {
  readonly account: AccountDrizzleDatabase;
  readonly authorization: AuthorizationDrizzleDatabase;
  readonly devices: DeviceDrizzleDatabase;
  readonly dashboard: DashboardDrizzleDatabase;
  readonly identity: IdentityDrizzleDatabase;
  /** The church's name and branding (ADR 0102 §9). */
  readonly installation: InstallationDrizzleDatabase;
  /**
   * Builds one ABI-v1 executor attributed to exactly one module, over that module's own pool, which
   * signs in as the module (ADR 0153 §3). Where one database role does everything, it is Core's pool.
   */
  readonly moduleExecutor: (moduleId: ModuleId) => ModuleDatabaseExecutor;
  /**
   * Signs in once as each of these modules, and returns the ids of those the database refused (ADR 0153
   * §7). Empty where one database role does everything, so modules have no login.
   */
  readonly refusedModuleSignIns: (moduleIds: readonly ModuleId[]) => Promise<readonly string[]>;
  readonly moduleConfiguration: ModuleConfigurationDrizzleDatabase;
  readonly moduleLifecycle: ModuleLifecycleDrizzleDatabase;
  /** The module inventory the audit's module records compare with (ADR 0086 §3). */
  readonly moduleInventory: ModuleInventoryDrizzleDatabase;
  /**
   * One trivial round trip on the shared pool, for readiness (`./health-routes.js`). The `SELECT 1`
   * runs in a read-only transaction carrying its own `SET LOCAL statement_timeout`, so PostgreSQL
   * cancels a stalled statement itself rather than the caller merely abandoning it; the pool's
   * session-wide `statement_timeout`/`query_timeout` remain the outer bound. The four statements
   * travel as one simple-protocol message, so the check costs a single round trip. On any failure
   * the pool discards that connection instead of returning it, so a transaction left open by a
   * cancelled statement never reaches another caller. Rejects with whatever the driver raised; no
   * caller may surface it.
   */
  readonly ping: (statementTimeoutMs: number) => Promise<void>;
  /**
   * Whether this handle's role owns the security audit's tables: single-role mode, an installation
   * not yet converted to the database roles (ADR 0084). Only then may the API seal in its own process.
   * In a converted installation the audit worker seals as the sealer role (P4), and the runtime role
   * holds no privilege that sealing needs. False when the audit is not installed, or on any failure:
   * the API never seals on a guess.
   */
  readonly ownsSecurityAudit: () => Promise<boolean>;
  /**
   * Starts the security audit sealer over this handle's pool (ADR 0080 §6). Its claim holds one
   * extra connection of its own, opened with the same URL and transport policy, never a pooled one.
   * Stop it before `close()`. The API starts it only when `ownsSecurityAudit()` (single-role mode).
   */
  readonly startSecurityAuditSealer: (options?: {
    readonly intervalMs?: number;
    readonly log?: (line: string) => void;
  }) => SecurityAuditSealer;
  /**
   * The security audit's boundary recorder over this handle's pool (ADR 0080 §1 and §5): failed
   * sign-ins, sign-outs, refused tokens, and refused grant changes, written best effort after the
   * response, flood-bounded per process. Stop it before `close()`, so its last summaries are written.
   */
  readonly createSecurityAuditBoundaryRecorder: (options?: {
    readonly log?: (line: string) => void;
  }) => SecurityAuditBoundaryRecorder;
  /**
   * The account status lookup (ADR 0075 §2) for the runtime context of every module that declares
   * account events: `active`, `deactivated`, or `absent`, over this handle's pool.
   */
  readonly accountStatus: ModuleAccountStatusLookup;
  /** The connection the display-name resolver reads names on (ADR 0088 §8): this handle's pool. */
  readonly accountNames: DisplayNameQueryable;
  /** Where the administrative Account reads' service records are written, each on a dedicated
   * client in its own transaction (ADR 0097 §2–§3): this handle's pool. */
  readonly accountReadAudit: AccountReadAuditPool;
  /**
   * The account event dispatcher (ADR 0075 §3; plan task 11) for the running modules'
   * subscriptions: delivers at least once, in order within each Account's stream, with a handler's
   * effects committed together with its acknowledgement. Each consumer it delivers to is claimed on a
   * dedicated connection, at most four at once. Stop it before the module runtime stops, so no
   * handler runs while stop hooks do.
   */
  readonly startAccountEventDispatcher: (options: {
    readonly subscriptions: readonly AccountEventSubscription[];
    readonly log?: (line: string) => void;
  }) => EventDispatcher;
  /** Where Dashboard mail's transition records are written and read, each on a dedicated client in
   * its own durable transaction (ADR 0107): this handle's pool. */
  readonly mailTransitions: PostgresPoolHandle["pool"];
  /** Opens the one connection platform encryption's key work runs on, outside the pool, only while
   * there is key work to do (ADR 0081 §2; `core/src/encryption/key-connection.ts`). */
  readonly connectEncryptionKeys: ConnectEncryptionKeys;
  /** Closes Core's pool and every module's exactly once, regardless of how many typed views were
   * created over them. Safe to call from both a startup-failure cleanup path and normal shutdown. */
  readonly close: () => Promise<void>;
}

function pingStatement(statementTimeoutMs: number): string {
  // Interpolated rather than bound: neither SET nor a multi-statement simple query accepts
  // parameters. Only a positive safe integer can ever reach the SQL text.
  if (!Number.isSafeInteger(statementTimeoutMs) || statementTimeoutMs <= 0) {
    throw new RangeError("The ping statement timeout must be a positive integer.");
  }
  return `BEGIN READ ONLY; SET LOCAL statement_timeout = ${statementTimeoutMs}; SELECT 1; COMMIT`;
}

/**
 * Composes every PostgreSQL pool this process uses, each validated and timeout-bounded
 * (`createValidatedPostgresPool`, `@ekklesia/core/database`):
 *
 * - **Core's one pool,** wrapped by independent typed Drizzle views (`createIdentityDrizzleView`,
 *   `createAuthorizationDrizzleView`, `createDashboardDrizzleView`, `createModuleLifecycleView`,
 *   `createModuleConfigurationView`).
 * - **One small pool for each module** that has asked for an executor, signed in as that module (ADR
 *   0153 §3). It opens no connection before the module's first statement. With `shared` access, one
 *   database role does everything, and modules' executors use Core's pool.
 *
 * No domain owns or closes a pool in this composition — `close()` here is the only thing that ever
 * calls `pool.end()`. `createIdentityDrizzleDatabase`/`createAuthorizationDrizzleDatabase` remain
 * available, unaffected, and independently testable for callers that only need one domain.
 */
export function createApiDatabase(
  databaseUrl: string,
  moduleAccess: ModuleDatabaseAccess,
  options: PostgresPoolOptions = {},
): ApiDatabaseHandle {
  const core = createValidatedPostgresPool(databaseUrl, options);
  const { pool } = core;
  const modulePools = new Map<ModuleId, PostgresPoolHandle>();
  const modulePool = (moduleId: ModuleId): PostgresPoolHandle["pool"] => {
    if (moduleAccess.kind === "shared") {
      return pool;
    }
    let own = modulePools.get(moduleId);
    if (own === undefined) {
      own = createValidatedPostgresPool(moduleAccess.urlFor(moduleId), {
        ...options,
        maxConnections: MODULE_POOL_CONNECTIONS,
      });
      modulePools.set(moduleId, own);
    }
    return own.pool;
  };
  const moduleExecutor = (moduleId: ModuleId) =>
    createModuleDatabaseExecutor(modulePool(moduleId), { moduleId });
  const close = async () => {
    // Every pool is closed, whatever closing another one did.
    const closed = await Promise.allSettled(
      [...modulePools.values(), core].map((handle) => handle.close()),
    );
    const failure = closed.find((result) => result.status === "rejected");
    if (failure !== undefined) {
      throw failure.reason;
    }
  };
  // A dedicated client, never one from the pool: what a snapshot reader's claim holds, and what
  // platform encryption's key work runs on.
  const connectDedicated = async () => {
    const client = createValidatedPostgresClient(databaseUrl, options);
    try {
      await client.connect();
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    return client;
  };

  return Object.freeze({
    account: createAccountDrizzleView(pool),
    accountStatus: createAccountStatusLookup(pool),
    accountNames: pool,
    accountReadAudit: pool,
    startAccountEventDispatcher: (dispatcherOptions: {
      readonly subscriptions: readonly AccountEventSubscription[];
      readonly log?: (line: string) => void;
    }) =>
      startAccountEventDispatcher({
        ...dispatcherOptions,
        connect: connectDedicated,
        executorFor: (moduleId) => moduleExecutor(moduleId as ModuleId),
        moduleAccess: moduleAccess.kind,
        pool,
      }),
    authorization: createAuthorizationDrizzleView(pool),
    close,
    connectEncryptionKeys: connectDedicated,
    createSecurityAuditBoundaryRecorder: (recorderOptions = {}) =>
      createSecurityAuditBoundaryRecorder({ ...recorderOptions, pool }),
    devices: createDeviceDrizzleView(pool),
    dashboard: createDashboardDrizzleView(pool),
    identity: createIdentityDrizzleView(pool),
    installation: createInstallationDrizzleView(pool),
    moduleExecutor,
    refusedModuleSignIns: async (moduleIds: readonly ModuleId[]) =>
      moduleAccess.kind === "shared"
        ? Object.freeze([])
        : await checkModuleSignIns(moduleAccess, moduleIds, options),
    moduleConfiguration: createModuleConfigurationView(pool),
    moduleInventory: createModuleInventoryView(pool),
    moduleLifecycle: createModuleLifecycleView(pool),
    mailTransitions: pool,
    ownsSecurityAudit: async () => {
      try {
        const result = await pool.query<{ owns: boolean }>(
          `SELECT coalesce((SELECT c.relowner = r.oid
                              FROM pg_catalog.pg_class AS c, pg_catalog.pg_roles AS r
                             WHERE c.oid = to_regclass('ekklesia_core_security_audit')
                               AND r.rolname = current_user), false) AS owns`,
        );
        return result.rows[0]?.owns === true;
      } catch {
        return false;
      }
    },
    ping: async (statementTimeoutMs: number) => {
      await pool.query(pingStatement(statementTimeoutMs));
    },
    startSecurityAuditSealer: (sealerOptions = {}) =>
      startSecurityAuditSealer({
        ...sealerOptions,
        connect: connectDedicated,
        pool,
      }),
  });
}
