import { sql } from "drizzle-orm";
import type { SecurityAuditDrizzleExecutor } from "../audit/writer.js";

/** The actions that record what an owner asked for, and what became of it (ADR 0152 §2). */
export const PLATFORM_UPDATE_REQUEST_ACTION = "platform.update.request";
export const PLATFORM_UPDATE_RESULT_ACTION = "platform.update.result";

/** The key that an update's end is written down under: whoever writes it, the security audit has it once. */
export function platformUpdateResultKey(plan: string): string {
  return `${PLATFORM_UPDATE_RESULT_ACTION}:${plan}`;
}

/**
 * The plan of every update that the security audit says an owner asked for, now or at a moment, and that it has no
 * end of, the oldest first. The audit is the one durable record of the asking: it is written before the server is
 * asked.
 *
 * It reads the whole audit once, for which there is no index: it is asked when the API starts, and after a request
 * that failed, with nobody waiting for the answer.
 */
export async function readOpenPlatformUpdates(
  db: SecurityAuditDrizzleExecutor,
): Promise<readonly string[]> {
  const { rows } = await db.execute(
    sql`SELECT asked.metadata ->> 'planId' AS plan
          FROM ekklesia_core_security_audit AS asked
         WHERE asked.source = 'core' AND asked.action = ${PLATFORM_UPDATE_REQUEST_ACTION}
           AND asked.metadata ->> 'change' IN ('now', 'at')
           AND NOT EXISTS (
             SELECT 1 FROM ekklesia_core_security_audit AS ended
              WHERE ended.source = 'core' AND coalesce(ended.module_id, '') = ''
                AND ended.idempotency_key = ${platformUpdateResultKey("")} || (asked.metadata ->> 'planId'))
         ORDER BY asked.position`,
  );
  return rows.map(({ plan }) => String(plan));
}
