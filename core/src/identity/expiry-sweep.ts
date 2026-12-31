import { lt, sql } from "drizzle-orm";
import type { IdentityDrizzleDatabase } from "./database.js";
import { ekklesiaCoreSession, ekklesiaCoreVerification } from "./schema.js";

/**
 * Keeps stored sign-ins to what ADR 0081 §1 allows: no expired session or verification row, and no
 * session that says more about the client than its network and browser family.
 *
 * It deletes expired sessions and verification rows ("a Core sweep deletes expired sessions within a
 * day"). Better Auth refuses an expired row but deletes it only when someone presents it
 * again, so a browser that never comes back would leave its row, and what it says about the person,
 * in the database and in every backup for good.
 *
 * It ends nobody's access and changes no answer: an expired session is already anonymous, and an
 * expired token is refused exactly as an unknown one is. So it records nothing in the security audit
 * (ADR 0080: expiry is not an event).
 */

/** Once an hour: well inside the day ADR 0081 §1 allows, also when a pass fails. */
export const IDENTITY_EXPIRY_SWEEP_INTERVAL_MS = 60 * 60 * 1_000;

/**
 * One pass. `now` goes through the schema's own column mapping, as Better Auth's writes do, because
 * the columns carry no time zone. PostgreSQL checks a row again once it holds it, so a session
 * extended meanwhile stays.
 */
export async function deleteExpiredIdentityRows(
  db: IdentityDrizzleDatabase,
  now: Date = new Date(),
): Promise<void> {
  await db.delete(ekklesiaCoreSession).where(lt(ekklesiaCoreSession.expiresAt, now));
  await db.delete(ekklesiaCoreVerification).where(lt(ekklesiaCoreVerification.expiresAt, now));
}

/**
 * Reduces what a stored session says about the client, for the rows an earlier release wrote after
 * migration 0031 had reduced those it found: its API was still running while the migration was applied,
 * or was run again against the migrated database. Better Auth extends a session that stays in use, so
 * such a row could otherwise keep its full address and user agent for as long as it is used. The two
 * functions are the migration's own, and leave a row this release wrote untouched. No session ends.
 */
export async function reduceStoredSessionClients(db: IdentityDrizzleDatabase): Promise<void> {
  await db.execute(sql`
    UPDATE ekklesia_core_session
       SET ip_address = ekklesia_core_security_audit_client_network(ip_address),
           user_agent = ekklesia_core_security_audit_client_kind(user_agent)
     WHERE ip_address IS DISTINCT FROM ekklesia_core_security_audit_client_network(ip_address)
        OR user_agent IS DISTINCT FROM ekklesia_core_security_audit_client_kind(user_agent)`);
}

export interface IdentityExpirySweepOptions {
  readonly db: IdentityDrizzleDatabase;
  readonly intervalMs?: number;
  /** One fixed line per change of state. Defaults to `console.error`. */
  readonly log?: (line: string) => void;
}

export interface IdentityExpirySweep {
  /** Cancels the next pass and waits for the one in flight. Call before the pool closes. */
  stop(): Promise<void>;
}

/**
 * Runs a pass now and then every hour until stopped. Nothing waits for it: a failed pass is logged
 * once, as a fixed line, and the next one tries again. Several API processes may each run it.
 */
export function startIdentityExpirySweep(options: IdentityExpirySweepOptions): IdentityExpirySweep {
  const intervalMs = options.intervalMs ?? IDENTITY_EXPIRY_SWEEP_INTERVAL_MS;
  const log = options.log ?? ((line: string) => console.error(line));
  let stopped = false;
  let failing = false;
  let timer: NodeJS.Timeout | undefined;

  const pass = async (): Promise<void> => {
    try {
      await deleteExpiredIdentityRows(options.db);
      await reduceStoredSessionClients(options.db);
      if (failing) {
        failing = false;
        log("Stored sign-ins are being cleaned up again.");
      }
    } catch {
      // Deliberately without the error, which may carry SQL, a host, or a driver detail.
      if (!failing) {
        failing = true;
        log(
          "Cleaning up stored sign-ins failed and will be tried again. Expired sessions and sign-in links are still refused.",
        );
      }
    }
    if (!stopped) {
      timer = setTimeout(() => {
        running = pass();
      }, intervalMs);
      timer.unref?.();
    }
  };
  let running = pass();

  return Object.freeze({
    stop: async () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      await running;
    },
  });
}
