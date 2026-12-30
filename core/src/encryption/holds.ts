import type { EncryptionEnvironment } from "./activation.js";
import type { EncryptionDomain } from "./domains.js";
import { EncryptionError } from "./errors.js";
import type { DestructionTarget } from "./ledger-store.js";
import type { EncryptionQueryable } from "./store.js";

/** One thing in one domain, for which a hold is looked for or placed. */
export interface HeldData {
  readonly domain: EncryptionDomain;
  readonly target: DestructionTarget;
}

/**
 * The legal hold check (ADR 0081 §8; ADR 0083 §1). Core asks it twice before it destroys a key: in the
 * deletion's own transaction, and again after that commits, when the destruction is decided.
 *
 * **Placing a hold is the other half** (ADR 0168 §3; plan task 47). In its own transaction, and before the
 * hold counts, it asks `EncryptionService.holdCoverage` for all of that data at once, which takes the
 * registry's lock and says what the hold can still keep. Whoever places the hold is told that, and never
 * more than that:
 *
 * - it covers **what still exists**. What was destroyed earlier is in no answer;
 * - **each record the hold names is asked for by itself.** A person's answer says nothing about any one
 *   record of theirs;
 * - a record whose values are under its person's key has none of its own, so the person is asked for too;
 * - where no key is left the hold keeps nothing here. It may count only for what the data's owner finds in
 *   the same transaction, unencrypted or under the domain's shared key.
 */
export interface HoldCheck {
  /**
   * Whether a legal hold covers this data now. Runs on `db`, inside the caller's transaction, which holds
   * the hold registry's lock (`lockHolds`): a hold placed at the same moment is seen by one or the other.
   */
  covers(db: EncryptionQueryable, data: HeldData): Promise<boolean>;
}

/**
 * The check until the hold registry exists (plan task 47). No hold can be placed yet, so in
 * development nothing is held. **In production it refuses**: an installation whose holds cannot be
 * checked destroys no key, whatever else is active.
 */
export function holdsNotRegistered(environment: EncryptionEnvironment): HoldCheck {
  return Object.freeze({
    covers: async () => {
      if (environment !== "development") {
        throw new EncryptionError("ENCRYPTION_DESTRUCTION_UNAVAILABLE");
      }
      return false;
    },
  });
}
