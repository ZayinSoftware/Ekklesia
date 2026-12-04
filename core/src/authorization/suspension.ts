import type { PermissionId } from "@ekklesia/contracts";
import { type SQL, sql } from "drizzle-orm";
import { yieldClosure } from "./delegation.js";
import type { AuthorizationPermissionRecordFact } from "./ports.js";

/**
 * No new or expanded authorization while its permission is suspended (ADR 0076 §11, ADR 0091 §5).
 *
 * A change that gives access (a grant, an assignment, an extension or revival of either, a role's
 * new permission, an unarchived role) is checked here, **inside its own write transaction**, whoever
 * makes it, the owner included: the bypass satisfies who may make a change (§6), never whether the
 * data may hold it. Otherwise the change would wait, inert, and take effect the moment the operator
 * recovered the permission (ADR 0089), without anyone reviewing it.
 *
 * **The lock.** `SHARE` on the record table, for the rest of the transaction. The startup comparison
 * (ADR 0087 §3) and the operator's recovery (ADR 0089) take `SHARE ROW EXCLUSIVE`, which conflicts
 * with it, so a change and a state change serialize: a change decided here commits before the record
 * can change, or waits and reads what the other committed. `SHARE` does not conflict with itself,
 * so changes do not wait on one another. Callers take it after their own role, assignment, and
 * grant locks and before writing their audit record, the same order everywhere, and the comparison
 * and the recovery take no lock of theirs, so the two cannot deadlock.
 */
export async function lockPermissionRecords(tx: SuspensionTransaction): Promise<void> {
  // Bounded, as the recovery's own wait is: a comparison or recovery that never finishes fails the
  // change (a sanitized 503) instead of holding its connection. The bound applies to this lock only.
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${PERMISSION_RECORD_LOCK_TIMEOUT_MS}ms'`));
  await tx.execute(sql`LOCK TABLE "ekklesia_core_permission_record" IN SHARE MODE`);
  await tx.execute(sql`SET LOCAL lock_timeout TO DEFAULT`);
}

/** How long a change waits for the record table's lock (the recovery's default, ADR 0089). */
export const PERMISSION_RECORD_LOCK_TIMEOUT_MS = 10_000;

export interface SuspensionTransaction {
  execute(query: SQL): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

/**
 * Takes the lock, then returns the first permission (by id) in what `permissions` yield that is not
 * `active`, or `undefined`. "Yield" is the approved `implies` closure through active records of the
 * same owner (ADR 0090 §2), so an active permission that implies a suspended one counts as that one:
 * granting it would hand on the suspended one at recovery. A permission with no record is not
 * suspended; whether it may be used at all is the caller's rule.
 */
export async function suspendedAmong(
  tx: SuspensionTransaction,
  permissions: readonly string[],
): Promise<PermissionId | undefined> {
  await lockPermissionRecords(tx);
  return suspendedAmongLocked(tx, permissions);
}

/** `suspendedAmong` for a caller that already holds the record table's lock, taken its own way:
 * the relationship-grant writer bounds every one of its waits together (ADR 0096 §3). */
export async function suspendedAmongLocked(
  tx: SuspensionTransaction,
  permissions: readonly string[],
): Promise<PermissionId | undefined> {
  if (permissions.length === 0) {
    return undefined;
  }
  const result = await tx.execute(
    sql`SELECT permission_id, module_id, state, approved_implies
          FROM ekklesia_core_permission_record`,
  );
  const records = result.rows.map(
    (row) =>
      ({
        approvedBaseline: "restricted",
        approvedImplies: (row.approved_implies as string[] | null) ?? [],
        approvedScopes: [],
        moduleId: (row.module_id as string | null) ?? null,
        permissionId: row.permission_id as PermissionId,
        state: row.state as AuthorizationPermissionRecordFact["state"],
      }) satisfies AuthorizationPermissionRecordFact,
  );
  const states = new Map(records.map((record) => [record.permissionId as string, record.state]));
  return yieldClosure(permissions as PermissionId[], records).find((permission) => {
    const state = states.get(permission);
    return state !== undefined && state !== "active";
  });
}
