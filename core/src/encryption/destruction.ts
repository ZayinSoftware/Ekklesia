import { randomUUID } from "node:crypto";
import { recordEncryptionKeyDestroyed } from "./audit.js";
import {
  assertEncryptionRecordId,
  assertEncryptionSubject,
  type EncryptionDomain,
} from "./domains.js";
import { EncryptionError } from "./errors.js";
import type { HoldCheck } from "./holds.js";
import type { KeyLedger } from "./ledger.js";
import {
  completeDestruction,
  type DestructionTarget,
  eraseKeys,
  holdDestruction,
  insertDestruction,
  lockLedger,
  lockPendingDestruction,
  readKeysToDestroy,
  readPendingDestructions,
} from "./ledger-store.js";
import { type EncryptionQueryable, inKeyTransaction, readActiveDomainKey } from "./store.js";

/**
 * Destroying keys, in two phases (ADR 0083 §1), so that a key is never destroyed for a deletion that
 * did not happen, or for data a legal hold covers:
 *
 * 1. **In the deletion's own transaction**, the hold check passes and the destruction is asked for.
 *    Nothing is entered in the ledger and nothing is erased. If the deletion rolls back, nothing is
 *    pending, and the data stays readable.
 * 2. **After it commits**, holds are checked again, each key is entered in the ledger file, which is
 *    flushed to disk, and only then is its material erased.
 *
 * A crash between any two steps leaves work to finish, which the next pass does, here or in any other
 * process, and at the next start before anything encrypted is read.
 */
export interface DestructionRequest {
  /** The deletion's own id: opaque, never whose data it is. */
  readonly deletionId: string;
  readonly domain: EncryptionDomain;
  readonly target: DestructionTarget;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function checkedRequest(request: DestructionRequest): DestructionRequest {
  const { deletionId, target } = request;
  if (typeof deletionId !== "string" || !uuidPattern.test(deletionId)) {
    throw new EncryptionError("ENCRYPTION_INPUT_INVALID");
  }
  if (target.kind === "subject") {
    assertEncryptionSubject(target.subject);
  } else {
    assertEncryptionRecordId(target.recordId);
  }
  return request;
}

/** Phase one, on the deletion's own connection, inside its transaction. */
export async function requestKeyDestruction(
  transaction: EncryptionQueryable,
  holds: HoldCheck,
  request: DestructionRequest,
): Promise<void> {
  const { deletionId, domain, target } = checkedRequest(request);
  if (await holds.covers(transaction, { domain, target })) {
    throw new EncryptionError("ENCRYPTION_DESTRUCTION_HELD");
  }
  await insertDestruction(transaction, { deletionId, domain, id: randomUUID(), target });
}

export interface DestructionPass {
  /** The keys erased by this pass. */
  readonly destroyed: readonly string[];
  /** How many deletions a legal hold keeps waiting. */
  readonly held: number;
}

async function completeOne(
  db: EncryptionQueryable,
  ledger: KeyLedger,
  holds: HoldCheck,
  id: string,
): Promise<{ readonly destroyed: readonly string[]; readonly held: boolean }> {
  return inKeyTransaction(db, async () => {
    // One process at a time from here on, so each key is entered in the ledger once.
    await lockLedger(db);
    const pending = await lockPendingDestruction(db, id);
    if (pending === undefined) return { destroyed: [], held: false };
    const { domain, target } = pending;
    if (await holds.covers(db, { domain, target })) {
      await holdDestruction(db, id);
      return { destroyed: [], held: true };
    }
    // Making a key in this domain waits for this lock, and then finds the destruction and refuses. So
    // no key of this subject or record can be made after the ones read here.
    await readActiveDomainKey(db, domain, { lock: true });
    const keys = await readKeysToDestroy(db, pending);
    const entries = await ledger.enter(
      db,
      keys.map((key) => ({
        dataClass: domain.dataClass,
        domain: domain.id,
        keyId: key.id,
        owner: domain.owner,
        purpose: key.purpose,
      })),
    );
    const destroyed = await eraseKeys(
      db,
      keys.map((key) => key.id),
    );
    for (const entry of entries) {
      await recordEncryptionKeyDestroyed(db, entry, pending.deletionId);
    }
    await completeDestruction(db, id, destroyed.length);
    return { destroyed, held: false };
  });
}

/** Phase two, for every deletion that has committed. Each is completed in a transaction of its own. */
export async function completeKeyDestructions(
  db: EncryptionQueryable,
  ledger: KeyLedger,
  holds: HoldCheck,
): Promise<DestructionPass> {
  const destroyed: string[] = [];
  let held = 0;
  for (const id of await readPendingDestructions(db)) {
    const result = await completeOne(db, ledger, holds, id);
    destroyed.push(...result.destroyed);
    if (result.held) held += 1;
  }
  return Object.freeze({ destroyed: Object.freeze(destroyed), held });
}
