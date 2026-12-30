import {
  authorizationScopeSchema,
  type EkklesiaUserId,
  isEkklesiaUserId,
  isModuleDatabaseError,
  type ModuleId,
  ModuleRelationshipGrantError,
  type ModuleRelationshipGrantResult,
  type ModuleRelationshipGrants,
  type ModuleRelationshipRevokeResult,
  type PermissionId,
  permissionIdSchema,
} from "@ekklesia/contracts";
import { DatabaseError } from "pg";
import { runCoreWorkInModuleTransaction } from "../modules/database-abi.js";
import {
  RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH,
  RelationshipGrantRefused,
  type RelationshipGrantWriter,
} from "./relationship-grant-store.js";

/**
 * `services.relationshipGrants` for one module (ADR 0096 §2–§4): the writer, bound to the module Core
 * started, run in the module's own transaction through Core's savepoint there.
 *
 * - **Identity** comes only from this binding, and the transaction must be one Core created for the
 *   same module: nothing the module passes names a module.
 * - **Results:** a refusal and a lock wait are results, with nothing of Core's kept. Everything else
 *   throws a `ModuleRelationshipGrantError` with a static message; nothing it carries came from the
 *   request or the database. The source reference is never logged, recorded, or returned.
 * - **Never a false success:** `granted` and `revoked` are returned only after the writes and their
 *   records all succeeded in the module's transaction.
 */

/** SQLSTATEs of a wait that did not end in time, or of a conflict a retry may not meet again: the
 * savepoint is undone and the transaction stays usable. */
const UNAVAILABLE_SQL_STATES: ReadonlySet<string> = new Set([
  "55P03", // lock_not_available: a lock_timeout, here the writer's own bound
  "40P01", // deadlock_detected: two transactions waiting on each other's locks
  "40001", // serialization_failure
  "57014", // query_canceled: a statement_timeout the module set, or a cancellation
]);

/** The transaction itself could not take Core's work: aborted by an earlier failed statement. */
const TRANSACTION_INVALID_SQL_STATES: ReadonlySet<string> = new Set(["25P02", "25P01", "25006"]);

/** C0 and C1 controls, and DEL (Unicode general category Cc). */
const CONTROL_CHARACTER = /\p{Cc}/u;

function invalidRequest(): ModuleRelationshipGrantError {
  return new ModuleRelationshipGrantError("MODULE_RELATIONSHIP_GRANT_REQUEST_INVALID");
}

function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalidRequest();
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw invalidRequest();
  }
  return value as Record<string, unknown>;
}

function sourceRefOf(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH ||
    value.trim() !== value ||
    CONTROL_CHARACTER.test(value)
  ) {
    throw invalidRequest();
  }
  return value;
}

function permissionOf(value: unknown, moduleId: ModuleId): PermissionId {
  const parsed = permissionIdSchema.safeParse(value);
  // Only the module's own namespace: a permission of another module's, or of Core's, is a
  // programming error, never a request Core weighs (ADR 0076 §4).
  if (!parsed.success || parsed.data !== value || !parsed.data.startsWith(`${moduleId}.`)) {
    throw invalidRequest();
  }
  return parsed.data as PermissionId;
}

/** Exactly as given (ADR 0100 §2): the contract accepts it unchanged, or the request is refused. */
function accountOf(value: unknown): EkklesiaUserId {
  if (!isEkklesiaUserId(value)) throw invalidRequest();
  return value;
}

function scopeOf(value: unknown) {
  if (value === undefined) return undefined;
  const parsed = authorizationScopeSchema.safeParse(value);
  if (!parsed.success || parsed.data !== value) throw invalidRequest();
  return parsed.data;
}

/**
 * Runs the work in the module's transaction, and turns what can go wrong into the contract's terms.
 * `refused` comes back as a value the caller maps; every other failure is decided here.
 */
async function inModuleTransaction<T>(
  transaction: unknown,
  moduleId: ModuleId,
  work: Parameters<typeof runCoreWorkInModuleTransaction<T>>[2],
): Promise<T | { readonly unavailable: true } | RelationshipGrantRefused> {
  let running: Promise<T>;
  try {
    running = runCoreWorkInModuleTransaction(transaction, moduleId, work);
  } catch {
    // Not a transaction Core created for this module: the base executor, a fenced executor's own,
    // another module's, or anything else. Nothing was sent.
    throw new ModuleRelationshipGrantError("MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID");
  }
  try {
    return await running;
  } catch (error) {
    if (error instanceof RelationshipGrantRefused) {
      return error;
    }
    if (error instanceof DatabaseError && typeof error.code === "string") {
      if (UNAVAILABLE_SQL_STATES.has(error.code)) {
        return { unavailable: true };
      }
      // An Account deleted between the writer's check and its insert.
      if (error.code === "23503") {
        return new RelationshipGrantRefused("account-not-found");
      }
    }
    if (isModuleDatabaseError(error)) {
      // The scope refused before any of Core's statements ran: finished, busy, not read committed
      // read-write, or no longer committable; or Core's savepoint could not open in it.
      if (
        error.code === "MODULE_DATABASE_SCOPE_CLOSED" ||
        error.code === "MODULE_DATABASE_SCOPE_INACTIVE" ||
        error.code === "MODULE_DATABASE_TRANSACTION_OPTION_INVALID" ||
        error.code === "MODULE_DATABASE_REQUEST_INVALID" ||
        (error.sqlState !== undefined && TRANSACTION_INVALID_SQL_STATES.has(error.sqlState))
      ) {
        throw new ModuleRelationshipGrantError("MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID");
      }
    }
    throw new ModuleRelationshipGrantError("MODULE_RELATIONSHIP_GRANT_FAILED");
  }
}

export interface ModuleRelationshipGrantsOptions {
  readonly moduleId: ModuleId;
  readonly writer: RelationshipGrantWriter;
  /** Resolves when this module may give or take away access: a change of modules that is not decided
   * holds it (`ModuleHold`, ADR 0143 §6). */
  readonly untilChangeable?: () => Promise<void>;
}

export function createModuleRelationshipGrants(
  options: ModuleRelationshipGrantsOptions,
): ModuleRelationshipGrants {
  const { moduleId, untilChangeable = () => Promise.resolve(), writer } = options;
  return Object.freeze({
    grant: async (
      transaction: unknown,
      request: unknown,
    ): Promise<ModuleRelationshipGrantResult> => {
      const fields = record(request, ["account", "permission", "scope", "sourceRef"]);
      const scope = scopeOf(fields.scope);
      const input = {
        account: accountOf(fields.account),
        permission: permissionOf(fields.permission, moduleId),
        ...(scope === undefined ? {} : { scope }),
        sourceRef: sourceRefOf(fields.sourceRef),
      };
      await untilChangeable();
      const outcome = await inModuleTransaction(transaction, moduleId, (session) =>
        writer.grant(session, moduleId, input),
      );
      if (outcome instanceof RelationshipGrantRefused) {
        return Object.freeze({ outcome: "refused", reason: outcome.reason });
      }
      if ("unavailable" in outcome) {
        return Object.freeze({ outcome: "unavailable" });
      }
      return Object.freeze({ created: outcome.created, outcome: "granted" });
    },

    revoke: async (
      transaction: unknown,
      request: unknown,
    ): Promise<ModuleRelationshipRevokeResult> => {
      const fields = record(request, ["permission", "sourceRef"]);
      const input = {
        ...(fields.permission === undefined
          ? {}
          : { permission: permissionOf(fields.permission, moduleId) }),
        sourceRef: sourceRefOf(fields.sourceRef),
      };
      await untilChangeable();
      const outcome = await inModuleTransaction(transaction, moduleId, (session) =>
        writer.revoke(session, moduleId, input),
      );
      if (outcome instanceof RelationshipGrantRefused) {
        // A revocation is never refused; the writer has no refusal of one.
        throw new ModuleRelationshipGrantError("MODULE_RELATIONSHIP_GRANT_FAILED");
      }
      if ("unavailable" in outcome) {
        return Object.freeze({ outcome: "unavailable" });
      }
      return Object.freeze({ outcome: "revoked", revoked: outcome.revoked });
    },
  }) as ModuleRelationshipGrants;
}
