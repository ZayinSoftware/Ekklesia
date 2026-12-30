import type { EncryptionEnvironment } from "./activation.js";
import type { EncryptionDomain } from "./domains.js";
import { EncryptionError } from "./errors.js";
import type { DestructionTarget } from "./ledger-store.js";
import type { EncryptionQueryable } from "./store.js";

/**
 * The legal hold check (ADR 0081 §8; ADR 0083 §1). Core asks it twice before it destroys a key: in the
 * deletion's own transaction, and again after that commits, when the destruction is decided.
 *
 * **Placing a hold is the other half** (ADR 0168 §3; plan task 47). Under the same lock, and before the
 * hold counts, it asks `isDestructionDecided` for the same data: when the destruction was decided, the
 * hold comes too late, and whoever places it is told so.
 */
export interface HoldCheck {
  /**
   * Whether a legal hold covers this data now. Runs on `db`, inside the caller's transaction, and takes
   * the hold registry's lock, so that a hold placed at the same moment is seen by one or the other.
   */
  covers(
    db: EncryptionQueryable,
    data: { readonly domain: EncryptionDomain; readonly target: DestructionTarget },
  ): Promise<boolean>;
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
